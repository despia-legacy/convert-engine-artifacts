How the files in this directory were made (unmodified upstream source, no patches).

    git clone https://github.com/seanghay/skiamovin && git -C skiamovin checkout ba113f8bb78074e94732e7cde3f351f48fcba0da
    git clone https://github.com/emscripten-core/emsdk && (cd emsdk && ./emsdk install 4.0.7 && ./emsdk activate 4.0.7)
    . emsdk/emsdk_env.sh
    rustup toolchain install 1.99.0 && rustup target add wasm32-unknown-emscripten
    cd skiamovin && npm ci --ignore-scripts
    npm run build:wasm            # upstream's scripts/build-wasm.mjs: panic=abort, opt-level s, fat LTO
    (cd packages/skiamovin && npm run build)   # tsc -> dist/

Shipped here: packages/skiamovin/wasm/skiamovin.{js,wasm} as wasm/, and every dist/**/*.js of the tsc output as dist/
(no .d.ts, no source maps). The page layout must keep dist/ and wasm/ side by side: dist/native/loader-wasm.js loads
../../wasm/skiamovin.js and .wasm relative to itself.

Reproducibility: the wasm and the glue hash the same in two independent builds on different hosts paths
(dc73649611d36705d0688725d1e36582a94f6c84bd85e75d264788f100c4715f and
d88e06f92e8c176c5df4eaab439897b5b9bb9a0ae2ce9efbe5dcc365a6d3649d).

Not shipped here, and resolved by the page that uses it: the npm packages that dist/ imports by bare name (mediabunny
MPL-2.0 (peer dependency), earcut ISC, pele MIT, perfect-freehand MIT, shiki MIT, gl-transitions MIT).

FILES.sha256 lists every file in this directory (sha256sum format) except itself and build/.
