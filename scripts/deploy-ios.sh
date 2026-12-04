#!/usr/bin/env bash
set -euo pipefail

# 讀取放喺 MacBook 本地（唔入 Git）嘅私密設定
# 入面包含：ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH, KEYCHAIN_PASS
source "$HOME/.appstoreconnect/exit-rush.env"

cd "$(dirname "$0")/.."

echo "==> 1. 同步最新 main 分支"
git fetch origin main
git checkout main
git pull --ff-only origin main

echo "==> 2. 構建 Web 資源並同步 Capacitor iOS"
npm ci
npm run build
npx cap sync ios

echo "==> 3. 自動遞增 iOS Build Number"
BUILD_NUM=$(git rev-list --count HEAD)
(cd ios/App && xcrun agvtool new-version -all "$BUILD_NUM")

echo "==> 4. 解鎖 Keychain 並 Archive + 上傳 TestFlight (Build $BUILD_NUM)"
security unlock-keychain -p "$KEYCHAIN_PASS" "$HOME/Library/Keychains/login.keychain-db"

ARCHIVE_PATH="/tmp/ExitRush-${BUILD_NUM}.xcarchive"

caffeinate -dims xcodebuild \
  -project ios/App/App.xcodeproj \
  -scheme App \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE_PATH" \
  -allowProvisioningUpdates \
  -authenticationKeyPath "$ASC_KEY_PATH" \
  -authenticationKeyID "$ASC_KEY_ID" \
  -authenticationKeyIssuerID "$ASC_ISSUER_ID" \
  archive

caffeinate -dims xcodebuild \
  -exportArchive \
  -archivePath "$ARCHIVE_PATH" \
  -exportOptionsPlist ios/ExportOptions.plist \
  -exportPath "/tmp/ExitRush-export-${BUILD_NUM}" \
  -allowProvisioningUpdates \
  -authenticationKeyPath "$ASC_KEY_PATH" \
  -authenticationKeyID "$ASC_KEY_ID" \
  -authenticationKeyIssuerID "$ASC_ISSUER_ID"

echo "==> 完成！Build $BUILD_NUM 已上傳至 App Store Connect / TestFlight。"
