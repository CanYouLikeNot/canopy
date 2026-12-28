#!/bin/sh
set -eu
mkdir -p build
/usr/bin/clang++ -std=c++20 -mmacosx-version-min=13.0 -O3 -Wall -Wextra -Werror native/main.cpp -lsqlite3 -framework CoreServices -framework CoreFoundation -o build/canopy-scan
/usr/bin/codesign --verify --strict build/canopy-scan
/usr/bin/clang++ -std=c++20 -mmacosx-version-min=13.0 -O2 -fobjc-arc -Wall -Wextra -Werror native/transfer.mm -framework Foundation -lsqlite3 -o build/canopy-transfer
/usr/bin/codesign --verify --strict build/canopy-transfer
# Use the headers belonging to the local Node runtime. No package downloads.
/usr/bin/clang++ -std=c++20 -mmacosx-version-min=13.0 -O2 -fobjc-arc -Wall -Wextra -Werror -c native/monitor.mm -o build/monitor.o
/usr/bin/clang++ -std=c++20 -mmacosx-version-min=13.0 -O2 -Wall -Wextra -Werror -c native/stop.cpp -o build/stop.o
node_headers=$(node -p 'require("node:path").resolve(process.execPath,"../../include/node")')
/usr/bin/clang++ -std=c++20 -mmacosx-version-min=13.0 -O2 -fobjc-arc -Wall -Wextra -Werror -DNAPI_VERSION=8 -I"$node_headers" native/system.mm build/monitor.o -framework Foundation -bundle -undefined dynamic_lookup -o build/canopy-system.node
/usr/bin/codesign --verify --strict build/canopy-system.node
