# 内置 HTML5 解析器

- parse5 7.3.0 (MIT), https://www.npmjs.com/package/parse5/v/7.3.0
- entities 6.0.1 (BSD-2-Clause), https://www.npmjs.com/package/entities/v/6.0.1

从 npm 官方包使用 Bun 1.3.13 构建成单文件 ESM：
bun build .vendor-build/node_modules/parse5/dist/index.js --target=node --format=esm --outfile=server/vendor/parse5-bundle.js

原始许可证随仓保留。运行时直接导入本文件，无 node_modules、网络或构建工具依赖。

构建文件 SHA-256：

0ac0022e90d6321ad7aba80a6960c9984e56ce574e19bec0f1fb9a183d97cd0d
