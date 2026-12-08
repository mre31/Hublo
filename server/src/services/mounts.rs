use std::{
    ffi::OsString,
    io,
    os::unix::ffi::OsStringExt,
    path::{Path, PathBuf},
};

pub struct Mount {
    pub id: u64,
    pub device: String,
    pub path: PathBuf,
    pub filesystem: String,
    pub source: String,
}

pub fn mount_table() -> io::Result<Vec<Mount>> {
    Ok(std::fs::read_to_string("/proc/self/mountinfo")?
        .lines()
        .filter_map(parse)
        .collect())
}

fn parse(line: &str) -> Option<Mount> {
    let (metadata, filesystem) = line.split_once(" - ")?;
    let mut fields = metadata.split_whitespace();
    let id = fields.next()?.parse().ok()?;
    let device = fields.nth(1)?.to_owned();
    let path = PathBuf::from(unescape(fields.nth(1)?));
    let mut fields = filesystem.split_whitespace();
    let filesystem = fields.next()?.to_owned();
    let source = unescape(fields.next()?).to_string_lossy().into_owned();
    Some(Mount {
        id,
        device,
        path,
        filesystem,
        source,
    })
}

fn unescape(field: &str) -> OsString {
    let mut input = field.bytes().peekable();
    let mut output = Vec::with_capacity(field.len());
    while let Some(byte) = input.next() {
        if byte == b'\\' && input.peek().is_some_and(|b| matches!(b, b'0'..=b'3')) {
            let mut number = 0;
            for _ in 0..3 {
                number = number * 8 + input.next().unwrap_or(b'0').saturating_sub(b'0');
            }
            output.push(number);
        } else {
            output.push(byte);
        }
    }
    OsString::from_vec(output)
}

pub fn space(path: &Path) -> Option<(u64, u64)> {
    let stat = rustix::fs::statvfs(path).ok()?;
    let block = stat.f_frsize;
    Some((
        stat.f_blocks.saturating_mul(block),
        stat.f_blocks
            .saturating_sub(stat.f_bfree)
            .saturating_mul(block),
    ))
}
