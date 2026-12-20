# OOXML 真实文档回归：
#   1) 解析（块/样式/页眉页脚/批注/修订）
#   2) 无操作保存：每个 part 字节一致
#   3) 改第一个标题样式字体：生效，且其它 part 不变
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

Write-Host "OOXML corpus: $Corpus"
Push-Location (Join-Path $PSScriptRoot '..\src-tauri')
try {
    cargo test --lib ooxml::tests::regression_corpus_from_env -- --ignored --nocapture
}
finally {
    Pop-Location
}
