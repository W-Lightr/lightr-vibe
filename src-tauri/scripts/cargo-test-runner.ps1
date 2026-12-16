# Cargo test runner: supply a comctl32 v6 manifest to test executables.
#
# wry statically imports window-subclass APIs that only exist in comctl32 v6
# (SetWindowSubclass and friends). The app's bin gets a manifest from
# tauri-build, but lib unit-test executables do not: Cargo has no per-lib-test
# link-arg directive, and a global link arg collides with the bin's
# resource.lib (CVT1100 duplicate MANIFEST). Windows reads an external
# "<exe>.manifest" the same way as an embedded one, and this only affects test
# processes.
#
# Invoked by the `runner` entry in .cargo/config.toml: cargo passes
# [exe, test arguments...]. Anything outside target/<profile>/deps (for
# example a real `cargo run` binary) is executed unchanged.

param()

$exe = $args[0]
if (-not $exe) {
    Write-Error 'cargo test runner: missing executable path'
    exit 1
}
$rest = @($args | Select-Object -Skip 1)

# 测试二进制位置随 Cargo 版本不同：
# - 经典布局：target/<profile>/deps/
# - Cargo 1.100 的 build-dir 布局：target/<profile>/build/<pkg>/<hash>/out/
# 两者都要补 manifest；真实 `cargo run` 产物（target/<profile> 根目录）不动。
$parent = Split-Path -Leaf (Split-Path -Parent $exe)
if ($parent -eq 'deps' -or $parent -eq 'out') {
    $manifest = "$exe.manifest"
    if (-not (Test-Path -LiteralPath $manifest)) {
        $source = Join-Path (Split-Path -Parent $PSScriptRoot) 'tests.manifest'
        if (-not (Test-Path -LiteralPath $source)) {
            Write-Error "cargo test runner: manifest not found at $source"
            exit 1
        }
        Copy-Item -LiteralPath $source -Destination $manifest
    }
}

& $exe @rest
exit $LASTEXITCODE
