#!/bin/sh
set -eu

imobile_prefix="$(brew --prefix libimobiledevice)"
plist_prefix="$(brew --prefix libplist)"
mkdir -p build

clang \
  -std=c11 \
  -O2 \
  -Wall \
  -Wextra \
  -Werror \
  -I"$imobile_prefix/include" \
  -I"$plist_prefix/include" \
  scripts/ios-artifact-helper.c \
  -L"$imobile_prefix/lib" \
  -L"$plist_prefix/lib" \
  -Wl,-rpath,"$imobile_prefix/lib" \
  -Wl,-rpath,"$plist_prefix/lib" \
  -limobiledevice-1.0 \
  -lplist-2.0 \
  -o build/ios-artifact-helper
