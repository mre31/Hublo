fn main() {
    println!("cargo:rustc-check-cfg=cfg(hublo_frontend)");
    let dist = std::path::Path::new("../web/dist");
    if dist.join("index.html").is_file() {
        println!("cargo:rerun-if-changed=../web/dist");
        println!("cargo:rustc-cfg=hublo_frontend");
    } else {
        println!("cargo:rerun-if-changed=../web/dist/index.html");
    }
}
