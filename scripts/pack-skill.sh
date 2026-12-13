#!/bin/sh
# 发布副本随附当前 SDK，源码目录保留单一构建来源。
set -eu
cd "$(dirname "$0")/.."
name=agentic-ui-plugin-development
archive="$PWD/dist/$name.zip"
version=$(node -p "require('./sdk/package.json').version")
sdk="dist/agentic-ui-sdk-$version.tgz"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/$name/assets"
cp -R "skills/$name/SKILL.md" "skills/$name/agents" "skills/$name/references" "skills/$name/scripts" "$tmp/$name/"
cp "$sdk" "$tmp/$name/assets/agentic-ui-sdk.tgz"
(cd "$tmp" && zip -qr "$name.zip" "$name" -x '*/.DS_Store' '*/__pycache__/*')
mv "$tmp/$name.zip" "$archive"
echo "$archive"
