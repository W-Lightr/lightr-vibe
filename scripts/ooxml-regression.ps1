# OOXML 回归：合成语料 + 真实文档语料
#   1) 合成语料（20 份，覆盖页眉页脚/脚注/批注/修订/图片/超链接/混合格式/表格）
#   2) 真实文档语料：解析、无操作保存字节一致、改样式、表格、批注/脚注、图片、修订
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/ooxml-regression.ps1
#   powershell ... -File scripts/ooxml-regression.ps1 -Corpus "D:\docs\fixtures"
param(
    [string]$Corpus = (Join-Path $env:USERPROFILE 'Downloads')
)

$ErrorActionPreference = 'Stop'
$env:LIGHTR_OOXML_CORPUS = $Corpus
$env:PYTHONIOENCODING = 'utf-8'

Write-Host "OOXML synthetic corpus (20 docs)"
Push-Location (Join-Path $PSScriptRoot '..\src-tauri')
try {
    cargo test --lib ooxml::tests::regression_synthetic_corpus
    Write-Host "OOXML real corpus: $Corpus"
    cargo test --lib ooxml::tests::regression_corpus_from_env -- --ignored --nocapture
}
finally {
    Pop-Location
}
