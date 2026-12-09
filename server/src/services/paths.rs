use std::{
    ffi::OsStr,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, PermissionsExt},
    },
    path::{Path, PathBuf},
};

use rustix::{
    fs::{self as unix, Mode, OFlags, RenameFlags, ResolveFlags},
    io::Errno,
};

use crate::error::{AppError, Result};

pub const TEMP_PREFIX: &str = ".hublo-";

#[derive(Clone, Debug, Eq, PartialEq, Hash)]
pub struct VirtualPath {
    pub id: String,
    pub parts: Vec<String>,
}

impl VirtualPath {
    pub fn parse(path: &str) -> Result<Self> {
        let path = path
            .strip_prefix('/')
            .ok_or_else(|| AppError::invalid("Expected an absolute virtual path"))?;
        let mut components = path.trim_end_matches('/').split('/');
        let id = components
            .next()
            .filter(|id| !id.is_empty())
            .ok_or_else(|| AppError::invalid("Select a file location"))?;
        valid_component(id)?;
        let parts = components
            .map(|name| {
                valid_component(name)?;
                Ok(name.to_owned())
            })
            .collect::<Result<_>>()?;
        Ok(Self {
            id: id.to_owned(),
            parts,
        })
    }

    pub fn name(&self) -> &str {
        self.parts.last().unwrap_or(&self.id)
    }

    pub fn leaf(&self) -> Result<(Self, &str)> {
        let (name, parents) = self
            .parts
            .split_last()
            .ok_or_else(|| AppError::forbidden("Cannot modify a location root"))?;
        Ok((
            Self {
                id: self.id.clone(),
                parts: parents.to_vec(),
            },
            name,
        ))
    }

    pub fn join(&self, name: &str) -> Self {
        let mut path = self.clone();
        path.parts.push(name.to_owned());
        path
    }

    pub fn relative(&self) -> PathBuf {
        self.parts.iter().collect()
    }
}

impl std::fmt::Display for VirtualPath {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "/{}", self.id)?;
        for part in &self.parts {
            write!(formatter, "/{part}")?;
        }
        Ok(())
    }
}

pub fn valid_component(name: &str) -> Result<()> {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains(['/', '\\', '\0'])
        || name.starts_with(TEMP_PREFIX)
    {
        return Err(AppError::forbidden("Invalid or reserved path component"));
    }
    if name.len() > 255 {
        return Err(AppError::invalid("File name exceeds 255 bytes"));
    }
    Ok(())
}

pub fn upload_parts(name: &str) -> Result<Vec<&str>> {
    let drive = name.as_bytes();
    if drive.len() >= 2 && drive[0].is_ascii_alphabetic() && drive[1] == b':' {
        return Err(AppError::forbidden("Expected a relative upload filename"));
    }
    let parts: Vec<_> = name.split('/').collect();
    for name in &parts {
        valid_component(name)?;
    }
    Ok(parts)
}

pub struct Node {
    pub fd: File,
    pub metadata: Metadata,
}

impl Node {
    fn from_fd(fd: File) -> Result<Self> {
        let metadata = fd.metadata()?;
        Ok(Self { fd, metadata })
    }

    pub fn dir(&self) -> Result<()> {
        if self.metadata.is_dir() {
            Ok(())
        } else {
            Err(AppError::invalid("Expected a directory"))
        }
    }

    pub fn regular(&self) -> Result<()> {
        if self.metadata.is_file() {
            Ok(())
        } else {
            Err(AppError::invalid("Expected a regular file"))
        }
    }

    pub fn safe_type(&self) -> Result<()> {
        if self.metadata.is_dir() || self.metadata.is_file() {
            Ok(())
        } else {
            Err(AppError::forbidden("Unsupported file type"))
        }
    }

    pub fn path(&self) -> PathBuf {
        PathBuf::from(format!("/proc/self/fd/{}", self.fd.as_raw_fd()))
    }

    pub fn process_path(&self) -> PathBuf {
        PathBuf::from(format!(
            "/proc/{}/fd/{}",
            std::process::id(),
            self.fd.as_raw_fd()
        ))
    }

    pub fn real_path(&self) -> Result<PathBuf> {
        Ok(fs::read_link(self.path())?)
    }

    pub fn read(&self) -> Result<File> {
        self.regular()?;
        Ok(File::open(self.path())?)
    }

    pub fn children(&self) -> Result<fs::ReadDir> {
        self.dir()?;
        Ok(fs::read_dir(self.path())?)
    }

    pub fn child(&self, name: &OsStr) -> Result<Self> {
        self.dir()?;
        let fd = unix::openat(
            &self.fd,
            name,
            OFlags::PATH | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )?;
        Self::from_fd(File::from(fd))
    }
}

pub struct Root(Node);

impl Root {
    pub fn open(path: &Path) -> Result<Self> {
        let relative = path
            .strip_prefix("/")
            .map_err(|_| AppError::invalid("Location root must be absolute"))?;
        let slash = File::open("/")?;
        let root = open_no_links(&slash, relative)?;
        root.dir()?;
        Ok(Self(root))
    }

    pub fn at_mount(path: &Path) -> Result<Self> {
        let root = Self::open(path)?;
        let mount = super::mounts::mount_table()?
            .into_iter()
            .rev()
            .find(|mount| mount.path == path)
            .ok_or_else(|| AppError::not_found("File location is no longer mounted"))?;
        let stat = unix::statx(
            &root.0.fd,
            "",
            unix::AtFlags::EMPTY_PATH,
            unix::StatxFlags::MNT_ID,
        )?;
        if stat.stx_mnt_id != mount.id {
            return Err(AppError::not_found(
                "File location changed during resolution",
            ));
        }
        Ok(root)
    }

    pub fn resolve(&self, path: &VirtualPath) -> Result<Node> {
        let relative = path.relative();
        let opened = unix::openat2(
            &self.0.fd,
            dot_if_empty(&relative),
            OFlags::PATH | OFlags::CLOEXEC,
            Mode::empty(),
            ResolveFlags::BENEATH | ResolveFlags::NO_MAGICLINKS,
        );
        let node = match opened {
            Ok(fd) => Node::from_fd(File::from(fd))?,
            Err(Errno::XDEV) => {
                // openat2 rejects absolute links. Allow an absolute link whose canonical target
                // is inside the same root, then reopen its canonical path with symlinks disabled.
                let canonical_root = self.0.real_path()?;
                let canonical =
                    fs::canonicalize(self.0.path().join(relative)).map_err(|error| {
                        if error.kind() == io::ErrorKind::NotFound {
                            AppError::forbidden("Symlink target is outside the location or missing")
                        } else {
                            error.into()
                        }
                    })?;
                let safe = canonical
                    .strip_prefix(&canonical_root)
                    .map_err(|_| AppError::forbidden("Path escapes its location"))?;
                open_no_links(&self.0.fd, safe)?
            }
            Err(error) => return Err(error.into()),
        };
        // Recheck the descriptor itself so a raced rename cannot switch it outside the root.
        if !node.real_path()?.starts_with(self.0.real_path()?) {
            return Err(AppError::forbidden("Path escapes its location"));
        }
        node.safe_type()?;
        Ok(node)
    }

    pub fn parent(&self, path: &VirtualPath) -> Result<(Node, String)> {
        let (parent, leaf) = path.leaf()?;
        let parent = self.resolve(&parent)?;
        parent.dir()?;
        Ok((parent, leaf.to_owned()))
    }

    pub fn write_content(&self, path: &VirtualPath, content: &str) -> Result<Node> {
        let node = self.resolve(path)?;
        node.regular()?;
        let canonical = node.real_path()?;
        let root = self.0.real_path()?;
        let inside = canonical
            .strip_prefix(root)
            .map_err(|_| AppError::forbidden("Path escapes its location"))?;
        let directory = inside
            .parent()
            .ok_or_else(|| AppError::invalid("File has no parent directory"))?;
        let parent = open_no_links(&self.0.fd, directory)?;
        let name = inside
            .file_name()
            .ok_or_else(|| AppError::invalid("Invalid filename"))?;
        replace_content(&node, &parent, name, content)?;
        self.resolve(path)
    }

    pub fn make_dirs(
        &self,
        base: &VirtualPath,
        components: &[&str],
    ) -> Result<(VirtualPath, Node)> {
        let mut path = base.clone();
        let mut node = self.resolve(&path)?;
        node.dir()?;
        for name in components {
            path = path.join(name);
            match self.resolve(&path) {
                Ok(next) => node = next,
                Err(error) if error.status == axum::http::StatusCode::NOT_FOUND => {
                    match mkdir(&node, name) {
                        Ok(()) => {}
                        Err(error) if error.status == axum::http::StatusCode::CONFLICT => {}
                        Err(error) => return Err(error),
                    }
                    node = self.resolve(&path)?;
                }
                Err(error) => return Err(error),
            }
            node.dir()?;
        }
        Ok((path, node))
    }
}

fn dot_if_empty(path: &Path) -> &Path {
    if path.as_os_str().is_empty() {
        Path::new(".")
    } else {
        path
    }
}

fn open_no_links(parent: &File, path: &Path) -> Result<Node> {
    let fd = unix::openat2(
        parent,
        dot_if_empty(path),
        OFlags::PATH | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )?;
    Node::from_fd(File::from(fd))
}

pub fn mkdir(parent: &Node, name: &str) -> Result<()> {
    unix::mkdirat(&parent.fd, name, Mode::from_bits_truncate(0o777))?;
    Ok(())
}

pub fn rename(source: &Node, name: &OsStr, destination: &Node, target: &OsStr) -> Result<()> {
    rename_noreplace(source, name, destination, target)?;
    Ok(())
}

fn rename_noreplace(
    source: &Node,
    name: &OsStr,
    destination: &Node,
    target: &OsStr,
) -> rustix::io::Result<()> {
    match unix::renameat_with(
        &source.fd,
        name,
        &destination.fd,
        target,
        RenameFlags::NOREPLACE,
    ) {
        Err(Errno::INVAL | Errno::NOTSUP) => rename_compatible(source, name, destination, target),
        result => result,
    }
}

fn rename_compatible(
    source: &Node,
    name: &OsStr,
    destination: &Node,
    target: &OsStr,
) -> rustix::io::Result<()> {
    use unix::AtFlags;

    let flags = AtFlags::SYMLINK_NOFOLLOW;
    let original = unix::statat(&source.fd, name, flags)?;
    // NFS rejects rename flags. Reserve the target exclusively before exposing or moving data.
    let (reserved, cleanup, result) =
        if unix::FileType::from_raw_mode(original.st_mode) == unix::FileType::Directory {
            unix::mkdirat(&destination.fd, target, Mode::from_bits_truncate(0o700))?;
            let reserved = unix::statat(&destination.fd, target, flags)?;
            (
                reserved,
                AtFlags::REMOVEDIR,
                unix::renameat(&source.fd, name, &destination.fd, target),
            )
        } else {
            unix::linkat(&source.fd, name, &destination.fd, target, AtFlags::empty())?;
            (
                original,
                AtFlags::empty(),
                unix::unlinkat(&source.fd, name, AtFlags::empty()),
            )
        };

    if result.is_err()
        && unix::statat(&destination.fd, target, flags).is_ok_and(|current| {
            current.st_dev == reserved.st_dev && current.st_ino == reserved.st_ino
        })
    {
        let _ = unix::unlinkat(&destination.fd, target, cleanup);
    }
    result
}

pub fn collision_name(name: &str, index: usize) -> String {
    if index == 0 {
        return name.to_owned();
    }
    let path = Path::new(name);
    let (stem, extension) = match (
        path.file_stem().and_then(OsStr::to_str),
        path.extension().and_then(OsStr::to_str),
    ) {
        (Some(stem), Some(ext)) if !ext.is_empty() => (stem, format!(".{ext}")),
        _ => (name, String::new()),
    };
    let suffix = format!(" ({index})");
    let ext_boundary = extension.floor_char_boundary(255 - suffix.len());
    let extension = &extension[..ext_boundary];
    let stem = &stem[..stem.floor_char_boundary(255 - suffix.len() - extension.len())];
    format!("{stem}{suffix}{extension}")
}

pub fn publish_upload(temp: tempfile::NamedTempFile, target: &Node, name: &str) -> Result<String> {
    let temporary = temp
        .path()
        .file_name()
        .ok_or_else(|| AppError::internal("upload has no temporary filename"))?;
    for index in 0..10000 {
        let candidate = collision_name(name, index);
        match rename_noreplace(target, temporary, target, OsStr::new(&candidate)) {
            Ok(()) => {
                // The old name is absent. Disarm the temporary path's cleanup.
                let _ = temp.into_temp_path().keep();
                return Ok(candidate);
            }
            Err(Errno::EXIST) => {}
            Err(error) => return Err(error.into()),
        }
    }
    Err(AppError::conflict("Could not find a free upload filename"))
}

pub fn temp_file(dir: &Node) -> Result<tempfile::NamedTempFile> {
    Ok(tempfile::Builder::new()
        .prefix(TEMP_PREFIX)
        .tempfile_in(dir.path())?)
}

/// A staged upload becomes the user's file, so it follows the umask like any other new file.
/// `temp_file` would leave it readable by Hublo alone.
pub fn upload_file(dir: &Node) -> Result<tempfile::NamedTempFile> {
    Ok(tempfile::Builder::new()
        .prefix(TEMP_PREFIX)
        .permissions(fs::Permissions::from_mode(0o666))
        .tempfile_in(dir.path())?)
}

fn temp_dir(dir: &Node) -> Result<tempfile::TempDir> {
    Ok(tempfile::Builder::new()
        .prefix(TEMP_PREFIX)
        .tempdir_in(dir.path())?)
}

fn replace_content(node: &Node, parent: &Node, name: &OsStr, content: &str) -> Result<()> {
    let existing = parent.child(name)?;
    if node.metadata.dev() != existing.metadata.dev()
        || node.metadata.ino() != existing.metadata.ino()
    {
        return Err(AppError::conflict("File was replaced during editing"));
    }
    let mut temp = temp_file(parent)?;
    temp.write_all(content.as_bytes())?;
    temp.as_file()
        .set_permissions(fs::Permissions::from_mode(existing.metadata.mode() & 0o777))?;
    unix::renameat(
        &parent.fd,
        temp.path().file_name().unwrap_or_default(),
        &parent.fd,
        name,
    )?;
    let _ = temp.into_temp_path().keep();
    Ok(())
}

pub fn ensure_not_inside(source: &Node, destination: &Node) -> Result<()> {
    if source.metadata.is_dir() && destination.real_path()?.starts_with(source.real_path()?) {
        return Err(AppError::forbidden(
            "Cannot place a directory inside itself",
        ));
    }
    Ok(())
}

/// A finished copy waiting in a temporary directory beside its destination.
pub struct StagedCopy {
    temp: tempfile::TempDir,
    stage_dir: Node,
}

/// The slow part of a copy. It needs no lock because nothing is visible until it is published.
pub fn stage_copy(source: &Node, destination: &Node) -> Result<StagedCopy> {
    ensure_not_inside(source, destination)?;
    let temp = temp_dir(destination)?;
    copy_tree(source, &temp.path().join("item"))?;
    let stage_dir = Node::from_fd(File::open(temp.path())?)?;
    Ok(StagedCopy { temp, stage_dir })
}

pub fn publish_copy(staged: &StagedCopy, destination: &Node, name: &OsStr) -> Result<()> {
    let _ = &staged.temp;
    rename(&staged.stage_dir, OsStr::new("item"), destination, name)
}

/// Best-effort removal of an item this process created, used to undo a partial batch.
pub fn remove_item(parent: &Node, name: &OsStr) {
    let path = parent.path().join(name);
    let _ = match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(&path),
        Ok(_) => fs::remove_file(&path),
        Err(_) => Ok(()),
    };
}

pub fn move_item(source: &Node, name: &OsStr, destination: &Node, target: &OsStr) -> Result<()> {
    match rename_noreplace(source, name, destination, target) {
        Ok(()) => return Ok(()),
        Err(Errno::XDEV) => {}
        Err(error) => return Err(error.into()),
    }
    let original = source.child(name)?;
    ensure_not_inside(&original, destination)?;
    let staged_copy = temp_dir(destination)?;
    let item = OsStr::new("item");
    copy_tree(&original, &staged_copy.path().join(item))?;
    let dest_stage = Node::from_fd(File::open(staged_copy.path())?)?;

    let temp = temp_dir(source)?;
    let source_stage = Node::from_fd(File::open(temp.path())?)?;
    rename(source, name, &source_stage, item)?;
    let publish = (|| {
        let staged = source_stage.child(item)?;
        if staged.metadata.dev() != original.metadata.dev()
            || staged.metadata.ino() != original.metadata.ino()
        {
            return Err(AppError::conflict("Source changed during the move"));
        }
        rename(&dest_stage, item, destination, target)
    })();
    if let Err(error) = publish {
        if let Err(rollback) = rename(&source_stage, item, source, name) {
            let saved = temp.keep();
            tracing::error!(?rollback, path = ?saved, "move rollback left a staged copy");
        }
        return Err(error);
    }
    if let Err(error) = temp.close() {
        tracing::warn!(%error, "could not clean staged source after cross-device move");
    }
    Ok(())
}

fn copy_tree(source: &Node, path: &Path) -> Result<()> {
    let mut stack = Vec::new();
    let mut active = std::collections::HashSet::new();
    let mut current = Some((Node::from_fd(source.fd.try_clone()?)?, path.to_path_buf()));
    loop {
        if let Some((node, destination)) = current.take() {
            let metadata = &node.metadata;
            if metadata.is_dir() {
                let identity = (metadata.dev(), metadata.ino());
                if !active.insert(identity) {
                    return Err(AppError::forbidden("Cannot copy a directory cycle"));
                }
                fs::create_dir(&destination)?;
                let children = node.children()?;
                stack.push((node, children, destination, identity));
            } else if metadata.is_file() {
                let mut input = node.read()?;
                let mut output = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&destination)?;
                io::copy(&mut input, &mut output)?;
                output.set_permissions(fs::Permissions::from_mode(metadata.mode() & 0o777))?;
            } else if metadata.is_symlink() {
                let target = unix::readlinkat(&node.fd, "", Vec::new())?;
                use std::os::unix::ffi::OsStrExt;
                std::os::unix::fs::symlink(OsStr::from_bytes(target.as_bytes()), destination)?;
            } else {
                return Err(AppError::forbidden("Unsupported file type"));
            }
        }
        let Some((parent, children, destination, identity)) = stack.last_mut() else {
            return Ok(());
        };
        if let Some(child) = children.next() {
            let name = child?.file_name();
            // A live upload under this directory is staged outside the visible file tree.
            if !name.to_string_lossy().starts_with(TEMP_PREFIX) {
                current = Some((parent.child(&name)?, destination.join(name)));
            }
        } else {
            fs::set_permissions(
                &*destination,
                fs::Permissions::from_mode(parent.metadata.mode() & 0o777),
            )?;
            active.remove(identity);
            stack.pop();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_traversal_and_absolute_uploads() {
        for path in [
            "/home/../outside",
            "/home/./file",
            "/home/a//b",
            "/home/a\\b",
        ] {
            assert_eq!(
                VirtualPath::parse(path).unwrap_err().status,
                axum::http::StatusCode::FORBIDDEN
            );
        }
        assert!(VirtualPath::parse("/").is_err());
        for name in ["../a", "/a", "C:/a", "C:\\a", "a/../../b", "a/"] {
            assert!(upload_parts(name).is_err());
        }
        assert_eq!(
            upload_parts("folder/file.txt").unwrap(),
            ["folder", "file.txt"]
        );
    }

    #[test]
    fn resolves_only_inside_selected_root() {
        let fixture = tempfile::tempdir().unwrap();
        let base = fixture.path().join("home");
        let sibling = fixture.path().join("home-other");
        fs::create_dir_all(base.join("sub")).unwrap();
        fs::create_dir_all(&sibling).unwrap();
        fs::write(base.join("sub/ok.txt"), "ok").unwrap();
        fs::write(sibling.join("outside.txt"), "private").unwrap();
        use std::os::unix::fs::symlink;
        symlink("sub", base.join("relative")).unwrap();
        symlink(base.join("sub"), base.join("absolute")).unwrap();
        symlink(&sibling, base.join("outside")).unwrap();
        symlink("../home-other", base.join("relative-outside")).unwrap();
        let root = Root::open(&base).unwrap();
        for path in [
            "/home/sub/ok.txt",
            "/home/relative/ok.txt",
            "/home/absolute/ok.txt",
        ] {
            let resolved = root.resolve(&VirtualPath::parse(path).unwrap()).unwrap();
            assert_eq!(resolved.metadata.len(), 2);
        }
        for path in [
            "/home/outside/outside.txt",
            "/home/relative-outside/outside.txt",
        ] {
            let path = VirtualPath::parse(path).unwrap();
            assert_eq!(
                root.resolve(&path).err().unwrap().status,
                axum::http::StatusCode::FORBIDDEN
            );
            assert_eq!(
                root.parent(&path).err().unwrap().status,
                axum::http::StatusCode::FORBIDDEN
            );
        }
        assert!(root.parent(&VirtualPath::parse("/home").unwrap()).is_err());
    }

    #[test]
    fn rename_without_flag_support_preserves_existing_targets() {
        let fixture = tempfile::tempdir().unwrap();
        let root = Root::open(fixture.path())
            .unwrap()
            .resolve(&VirtualPath::parse("/home").unwrap())
            .unwrap();
        let from = OsStr::new("source");
        let to = OsStr::new("dest");
        fs::write(fixture.path().join(from), "updated").unwrap();
        fs::write(fixture.path().join(to), "original").unwrap();
        assert_eq!(rename_compatible(&root, from, &root, to), Err(Errno::EXIST));
        assert_eq!(fs::read(fixture.path().join(to)).unwrap(), b"original");
        fs::remove_file(fixture.path().join(to)).unwrap();
        rename_compatible(&root, from, &root, to).unwrap();
        assert_eq!(fs::read(fixture.path().join(to)).unwrap(), b"updated");
        fs::create_dir(fixture.path().join(from)).unwrap();
        fs::write(
            fixture.path().join(from).join("child"),
            "directory contents",
        )
        .unwrap();
        fs::remove_file(fixture.path().join(to)).unwrap();
        fs::create_dir(fixture.path().join(to)).unwrap();
        assert_eq!(rename_compatible(&root, from, &root, to), Err(Errno::EXIST));
        fs::remove_dir(fixture.path().join(to)).unwrap();
        rename_compatible(&root, from, &root, to).unwrap();
        assert!(fixture.path().join(to).join("child").is_file());
    }

    #[test]
    fn cross_filesystem_moves_preserve_directories_and_links() {
        let Ok(destination) = tempfile::tempdir_in("/dev/shm") else {
            return;
        };
        let source = tempfile::tempdir().unwrap();
        let path = VirtualPath::parse("/home").unwrap();
        let from = Root::open(source.path()).unwrap().resolve(&path).unwrap();
        let to = Root::open(destination.path())
            .unwrap()
            .resolve(&path)
            .unwrap();
        if from.metadata.dev() == to.metadata.dev() {
            return;
        }
        fs::create_dir(source.path().join("folder")).unwrap();
        fs::write(source.path().join("folder/file"), "contents").unwrap();
        std::os::unix::fs::symlink("file", source.path().join("folder/alias")).unwrap();
        fs::create_dir(destination.path().join("occupied")).unwrap();
        assert!(move_item(&from, OsStr::new("folder"), &to, OsStr::new("occupied")).is_err());
        assert!(source.path().join("folder/file").is_file());
        move_item(&from, OsStr::new("folder"), &to, OsStr::new("folder")).unwrap();
        assert!(!source.path().join("folder").exists());
        assert_eq!(
            fs::read(destination.path().join("folder/file")).unwrap(),
            b"contents"
        );
        assert_eq!(
            fs::read_link(destination.path().join("folder/alias")).unwrap(),
            Path::new("file")
        );
    }

    #[test]
    fn uploads_choose_free_names_without_overwriting() {
        let fixture = tempfile::tempdir().unwrap();
        let root = Root::open(fixture.path()).unwrap();
        let node = root.resolve(&VirtualPath::parse("/home").unwrap()).unwrap();
        fs::write(fixture.path().join("photo.jpg"), "original").unwrap();
        let ordinary = File::create(fixture.path().join("ordinary")).unwrap();
        for index in 1..=2 {
            let mut staged = upload_file(&node).unwrap();
            staged.write_all(b"new").unwrap();
            let published = publish_upload(staged, &node, "photo.jpg").unwrap();
            assert_eq!(published, format!("photo ({index}).jpg"));
            let published = fixture.path().join(published);
            assert_eq!(fs::read(&published).unwrap(), b"new");
            assert_eq!(
                fs::metadata(published).unwrap().mode(),
                ordinary.metadata().unwrap().mode()
            );
        }
        assert_eq!(
            fs::read(fixture.path().join("photo.jpg")).unwrap(),
            b"original"
        );
        assert_eq!(collision_name(".env", 1), ".env (1)");
        assert_eq!(collision_name("folder", 1), "folder (1)");
        assert!(collision_name(&"ü".repeat(120), 9999).len() <= 255);
    }
}
