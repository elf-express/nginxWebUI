#!/usr/bin/env bash
# nginxWebUI release script — 在開發分支執行，版號經 PR 合進 dev
#
# 動作流程：
#   1. 驗證分支與工作區乾淨
#   2. 改 pom.xml 的 nginxWebUI 版本（不會誤改 parent solon-parent 版本）
#   3. commit "chore(release): vX.Y.Z"；不 pull、不 push、不打 tag
#
# 後續手動動作：推送目前分支，開版號 PR 合進 dev。
# dev 通過 CI 後，由維護者確認並快轉 release，再由人建立及推送 annotated tag。
#
# 用法：scripts/release.sh 5.0.4

set -euo pipefail

VERSION="${1:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "用法：$0 <x.y.z>  （例如 $0 5.0.4）" >&2
  exit 1
fi

# === 1. 確認在允許的分支、工作區乾淨 ===
CURRENT_BRANCH="$(git branch --show-current)"
case "$CURRENT_BRANCH" in
  feat/*|fix/*|docs/*|chore/*|test/*|hotfix/*)
    : ;;
  *)
    echo "錯誤：請在開發分支執行（feat/fix/docs/chore/test/hotfix）（目前在 ${CURRENT_BRANCH}）" >&2
    exit 1
    ;;
esac

if ! git diff --quiet; then
  echo "錯誤：工作區有未 commit 的變更" >&2
  exit 1
fi
if ! git diff --cached --quiet; then
  echo "錯誤：staging area 有未 commit 的變更" >&2
  exit 1
fi

# === 2. 改 pom.xml 版本（分支由呼叫者預先從最新 origin/dev 開出）===
# pom.xml 第一個 <version> 是 <parent>solon-parent 的版本，不能改！
# 要改的是 <artifactId>nginxWebUI</artifactId> 之後的那個 <version>
CURRENT_VER=$(grep -A1 'artifactId>nginxWebUI' pom.xml | grep version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+')
echo "從 nginxWebUI $CURRENT_VER 升級到 $VERSION"

if [ "$CURRENT_VER" = "$VERSION" ]; then
  echo "錯誤：pom.xml 已經是 ${VERSION}，無需升版" >&2
  exit 1
fi

# 用 awk：先找到 <artifactId>nginxWebUI</artifactId>、再改它後面的第一個 <version>
awk -v new="$VERSION" '
  /<artifactId>nginxWebUI<\/artifactId>/ { found=1 }
  found && !done && /<version>[0-9]+\.[0-9]+\.[0-9]+<\/version>/ {
    sub(/<version>[0-9]+\.[0-9]+\.[0-9]+<\/version>/, "<version>" new "</version>")
    done=1; found=0
  }
  { print }
' pom.xml > pom.xml.tmp && mv pom.xml.tmp pom.xml

# === 3. 驗證改寫成功且沒誤改 parent ===
NEW_VER=$(grep -A1 'artifactId>nginxWebUI' pom.xml | grep version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+')
if [ "$NEW_VER" != "$VERSION" ]; then
  echo "錯誤：pom.xml 改寫失敗（預期 ${VERSION}、實際 ${NEW_VER}）" >&2
  git checkout -- pom.xml
  exit 1
fi

# parent 版本必須維持 3.10.7（當下的 Solon 版本；升 Solon 時同步改這裡）
PARENT_VER=$(awk '/<parent>/,/<\/parent>/' pom.xml | grep -oE '<version>[0-9.]+' | head -1 | sed 's/<version>//')
if [ "$PARENT_VER" != "3.10.7" ]; then
  echo "錯誤：誤改了 parent (solon-parent) 版本（現在是 ${PARENT_VER}、應是 3.10.7）" >&2
  git checkout -- pom.xml
  exit 1
fi
echo "✓ pom.xml: nginxWebUI=$NEW_VER, parent solon-parent=$PARENT_VER"

# === 4. commit（版號經 PR 合進 dev；tag 由人在 release 上建立）===
git add pom.xml
git commit -m "chore(release): v$VERSION"

echo ""
echo "✓ pom 已升到 $VERSION 並 commit。下一步："
echo "    git push -u origin $CURRENT_BRANCH"
echo "    gh pr create --base dev --head $CURRENT_BRANCH --title \"chore(release): v$VERSION\""
echo "    # 合併且 CI 全綠後，逐步確認：快轉 release → 人建立 annotated tag → 推送 tag → 驗證發版 → 快轉 main"
