(function (module) {
    const startupLoadingConfig = {
        designWidth: 0,
        designHeight: 0,
        scaleMode: "",
        textConfig: {
            style: {
                bottomRatio: 0.13,
                heightRatio: 0.04,
                widthRatio: 0.9,
                color: "#ffffff",
                fontSizeRatio: 0.026,
            },
        },
        barConfig: {
            style: {
                horizontalMarginRatio: 0.05,
                heightRatio: 0.018,
                paddingRatio: 0.003,
                bottomRatio: 0.09,
                backgroundColor: "#07C160",
            },
        },
    };

    // MD5 identifies exported file content; it is computed only for newly downloaded bytes.
    function dataMd5(data) {
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
        const shifts = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
            5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
            4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
            6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
        const constants = new Int32Array(64);
        for (let i = 0; i < 64; i++) constants[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
        const words = new Int32Array(16);
        const length = Math.ceil((bytes.length + 9) / 64) * 64;
        const state = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
        for (let offset = 0; offset < length; offset += 64) {
            words.fill(0);
            for (let i = 0; i < 64 && offset + i < bytes.length; i++) words[i >>> 2] |= bytes[offset + i] << ((i % 4) * 8);
            if (offset <= bytes.length && bytes.length < offset + 64) words[(bytes.length - offset) >>> 2] |= 0x80 << ((bytes.length % 4) * 8);
            if (offset === length - 64) {
                words[14] = bytes.length << 3;
                words[15] = Math.floor(bytes.length / 0x20000000);
            }
            let a = state[0], b = state[1], c = state[2], d = state[3];
            for (let i = 0; i < 64; i++) {
                let f, g;
                if (i < 16) { f = (b & c) | (~b & d); g = i; }
                else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
                else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
                else { f = c ^ (b | ~d); g = (7 * i) % 16; }
                const sum = (a + f + constants[i] + words[g]) | 0;
                a = d; d = c; c = b;
                b = (b + ((sum << shifts[i]) | (sum >>> (32 - shifts[i])))) | 0;
            }
            state[0] = (state[0] + a) | 0; state[1] = (state[1] + b) | 0;
            state[2] = (state[2] + c) | 0; state[3] = (state[3] + d) | 0;
        }
        return state.map(function (word) {
            let hex = "";
            for (let i = 0; i < 4; i++) hex += ((word >>> (i * 8)) & 255).toString(16).padStart(2, "0");
            return hex;
        }).join("");
    }

    function createRemoteDataPreparer(version) {
        if (!version || !/^[a-f0-9]{32}$/i.test(version.md5) || !Number.isSafeInteger(version.size) || version.size < 0) {
            throw new Error("Invalid exported Unity data version");
        }
        const md5 = version.md5.toLowerCase();
        const cacheDir = ral.env.USER_DATA_PATH + "/sud-unity-data";
        const filePath = cacheDir + "/" + md5 + ".data";
        const partPath = filePath + ".part";
        const fs = ral.getFileSystemManager();
        let dataDownloadXhr = null;
        let preparation = null;
        let dataBytes = null;
        let rejectReady = null;
        let restoreFetch = null;

        function removePart() {
            try { fs.unlinkSync(partPath); } catch (error) {}
        }

        function cleanupOldData() {
            try {
                fs.readdirSync(cacheDir).forEach(function (name) {
                    if (name === md5 + ".data") return;
                    // Only files created by this loader, including the former URL-based cache names.
                    if (!/^(?:[a-f0-9]{32}\.data(?:\.part)?|[a-f0-9]{1,8}-[A-Za-z0-9._-]+\.data(?:\.(?:br|gz|unityweb))?)$/i.test(name)) return;
                    const oldPath = cacheDir + "/" + name;
                    try {
                        if (!fs.statSync(oldPath, false).isFile()) return;
                        fs.unlinkSync(oldPath);
                    } catch (error) { console.warn("[SUD] Old data cleanup skipped: " + oldPath, error); }
                });
            } catch (error) { console.warn("[SUD] Data cache cleanup skipped", error); }
        }

        function writeDataFile(data) {
            return new Promise(function (resolve, reject) {
                try { fs.accessSync(cacheDir); } catch (error) { fs.mkdirSync(cacheDir, true); }
                fs.writeFile({ filePath: partPath, data: data, encoding: "binary", success: resolve, fail: reject });
            }).then(function () {
                if (fs.statSync(partPath, false).size !== version.size) throw new Error("Unity data cached size mismatch");
                let targetExists = false;
                try { fs.accessSync(filePath); targetExists = true; } catch (missing) {}
                // A wrong-size file at this version path was already rejected by prepare().
                if (targetExists) fs.unlinkSync(filePath);
                return new Promise(function (resolve, reject) {
                    fs.rename({ oldPath: partPath, newPath: filePath, success: resolve, fail: reject });
                });
            }).then(cleanupOldData);
        }

        function dispose() {
            if (dataDownloadXhr) dataDownloadXhr.abort();
            if (restoreFetch) restoreFetch();
            if (rejectReady) rejectReady(new Error("Unity data preparation aborted"));
        }

        function prepare(url, callbacks) {
            callbacks = callbacks || {};
            if (preparation) return preparation;
            let cached = null;
            try { cached = fs.statSync(filePath, false); } catch (error) {}
            const cacheHit = cached && cached.isFile() && cached.size === version.size;
            let resolveReady;
            preparation = {
                url: cacheHit ? filePath : url,
                ready: new Promise(function (resolve, reject) {
                    resolveReady = resolve;
                    rejectReady = reject;
                }),
            };

            // Install before Unity starts. Only its first matching GET consumes this bridge.
            const originalFetch = window.fetch;
            restoreFetch = function () {
                window.fetch = originalFetch;
                restoreFetch = null;
                dataBytes = null;
            };
            window.fetch = function (requestUrl, options = {}) {
                if (requestUrl !== preparation.url || (options.method || "GET").toUpperCase() !== "GET") {
                    return originalFetch.apply(this, arguments);
                }
                const bytes = dataBytes;
                restoreFetch();
                if (cacheHit) {
                    // The adapter's fetch resolves after its local file read finishes.
                    const response = originalFetch.apply(this, arguments);
                    response.then(function () { resolveReady(); }, rejectReady);
                    return response;
                }
                return bytes.then(function (buffer) {
                    return {
                        ok: true,
                        status: 200,
                        url: url,
                        headers: {
                            get: function (name) {
                                return name.toLowerCase() === "content-length" ? String(buffer.byteLength) : null;
                            },
                        },
                        arrayBuffer: function () { return Promise.resolve(buffer); },
                    };
                });
            };

            if (cacheHit) {
                if (callbacks.onCacheHit) callbacks.onCacheHit(filePath);
                return preparation;
            }
            removePart();
            dataBytes = new Promise(function (resolve, reject) {
                const xhr = dataDownloadXhr = new XMLHttpRequest();
                xhr.open("GET", url, true);
                xhr.timeout = 60000;
                xhr.responseType = "arraybuffer";
                xhr.onprogress = function (event) {
                    if (callbacks.onProgress) callbacks.onProgress(event.loaded || 0, event.total || version.size);
                };
                xhr.onload = function () {
                    if (xhr.status < 200 || xhr.status >= 300) {
                        reject(new Error("startup loading data download failed: " + url + ", status: " + xhr.status));
                        return;
                    }
                    resolve(xhr.response);
                };
                xhr.onerror = function () { reject(new Error("startup loading data download failed: " + url)); };
                xhr.ontimeout = function () { reject(new Error("startup loading data download timeout: " + url)); };
                xhr.onabort = function () { reject(new Error("startup loading data download aborted: " + url)); };
                xhr.send();
            }).then(function (data) {
                if (!(data instanceof ArrayBuffer) || data.byteLength !== version.size) throw new Error("Unity data downloaded size mismatch");
                if (dataMd5(data) !== md5) throw new Error("Unity data downloaded MD5 mismatch");

                // Cache persistence owns the temporary file and must not delay Unity startup.
                // These bytes must stay unchanged until the host finishes writing them.
                writeDataFile(data).catch(function (error) {
                    console.warn("[SUD] Data cache write skipped: " + filePath, error);
                }).finally(removePart);
                return data;
            }).finally(function () {
                dataDownloadXhr = null;
            });
            // Keep readiness independent from Unity's fetch: the loader can swallow fetch errors.
            dataBytes.then(function () { resolveReady(); }, function (error) {
                if (restoreFetch) restoreFetch();
                rejectReady(error);
            });
            return preparation;
        }
        return { prepare, dispose };
    }

    function createStartupLoading(options) {
        const startupLoadingCoverUrl = options.coverUrl;
        const remoteDataPreparer = createRemoteDataPreparer(options.dataFile);

        const loadingCanvas = sud.createCanvas();
        let gl;
        try {
            gl = loadingCanvas.getContext("webgl", {
                // Android starts with a translucent SurfaceView. Keep its pixel format during Loading.
                alpha: true,
                depth: false,
                stencil: false,
                antialias: false,
                preserveDrawingBuffer: true,
            });
        } catch (error) {
            const reason = error && (error.message || error.errMsg) || String(error);
            throw new Error("[SUD] Loading WebGL 1 context creation failed: " + reason);
        }
        if (!gl) throw new Error('[SUD] Loading canvas.getContext("webgl") returned ' + gl);
        // Runtime scales this offscreen buffer to the window when it presents each frame.
        const maxSize = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE));
        const maxViewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
        let width = Math.max(1, window.innerWidth);
        let height = Math.max(1, window.innerHeight);
        const fitsDouble = width * 2 <= Math.min(maxSize, maxViewport[0]) &&
            height * 2 <= Math.min(maxSize, maxViewport[1]);
        const scale = fitsDouble ? 2 : 0.5;
        loadingCanvas.width = Math.max(1, Math.floor(width * scale));
        loadingCanvas.height = Math.max(1, Math.floor(height * scale));
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

        let currentProgress = 0;
        let targetProgress = 0;
        let progressSpeed = 0;
        let lastRenderTime = null;
        let frameId = null;
        let onFinished = null;
        let dataProgress = 0;
        let unityProgress = 0;
        let dataProgressWeight = 0.7;

        let colorVertexShaderSource = [
            "attribute vec2 a_position;",
            "void main() {",
            "  gl_Position = vec4(a_position, 0.0, 1.0);",
            "}",
        ].join("\n");
        let colorFragmentShaderSource = [
            "precision mediump float;",
            "uniform vec4 u_color;",
            "void main() {",
            "  gl_FragColor = u_color;",
            "}",
        ].join("\n");
        let textureVertexShaderSource = [
            "attribute vec2 a_position;",
            "attribute vec2 a_uv;",
            "varying vec2 v_uv;",
            "void main() {",
            "  gl_Position = vec4(a_position, 0.0, 1.0);",
            "  v_uv = a_uv;",
            "}",
        ].join("\n");
        let textureFragmentShaderSource = [
            "precision mediump float;",
            "uniform sampler2D u_texture;",
            "varying vec2 v_uv;",
            "void main() {",
            "  gl_FragColor = texture2D(u_texture, v_uv);",
            "}",
        ].join("\n");

        function createShader(type, source) {
            let shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            return shader;
        }

        function createProgram(vertexSource, fragmentSource) {
            let program = gl.createProgram();
            const vertexShader = createShader(gl.VERTEX_SHADER, vertexSource);
            const fragmentShader = createShader(gl.FRAGMENT_SHADER, fragmentSource);
            gl.attachShader(program, vertexShader);
            gl.attachShader(program, fragmentShader);
            gl.linkProgram(program);
            gl.deleteShader(vertexShader);
            gl.deleteShader(fragmentShader);
            return program;
        }

        let colorProgram = createProgram(colorVertexShaderSource, colorFragmentShaderSource);
        let textureProgram = createProgram(textureVertexShaderSource, textureFragmentShaderSource);
        let colorPosition = gl.getAttribLocation(colorProgram, "a_position");
        let colorUniform = gl.getUniformLocation(colorProgram, "u_color");
        let texturePosition = gl.getAttribLocation(textureProgram, "a_position");
        let textureUv = gl.getAttribLocation(textureProgram, "a_uv");
        let vertexBuffer = gl.createBuffer();
        let uvBuffer = gl.createBuffer();
        let coverTexture = null;
        let disposed = false;

        const image = new Image();
        image.onload = function () {
            try {
                coverTexture = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, coverTexture);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
                updateCoverUvs();
            } catch (error) {
                if (coverTexture) gl.deleteTexture(coverTexture);
                coverTexture = null;
                console.warn("[SUD] Loading background upload failed: " + startupLoadingCoverUrl, error);
            }
        };
        image.onerror = function () {
            console.warn("[SUD] Loading background load failed: " + startupLoadingCoverUrl);
        };
        image.src = startupLoadingCoverUrl;

        function rectVertices(x, y, rectWidth, rectHeight) {
            const left = x / width * 2 - 1;
            const right = (x + rectWidth) / width * 2 - 1;
            const top = 1 - y / height * 2;
            const bottom = 1 - (y + rectHeight) / height * 2;
            return new Float32Array([
                left, top, right, top, left, bottom,
                left, bottom, right, top, right, bottom,
            ]);
        }

        function drawRect(x, y, rectWidth, rectHeight, color) {
            let vertices = rectVertices(x, y, rectWidth, rectHeight);
            gl.useProgram(colorProgram);
            gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STREAM_DRAW);
            gl.enableVertexAttribArray(colorPosition);
            gl.vertexAttribPointer(colorPosition, 2, gl.FLOAT, false, 0, 0);
            gl.uniform4fv(colorUniform, color);
            gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 2);
        }

        function hexToColor(hex, alpha) {
            let value = hex.charAt(0) === "#" ? hex.substring(1) : hex;
            let r = parseInt(value.substring(0, 2), 16) / 255;
            let g = parseInt(value.substring(2, 4), 16) / 255;
            let b = parseInt(value.substring(4, 6), 16) / 255;
            return [r, g, b, alpha];
        }

        function getLoadingScale() {
            let designWidth = startupLoadingConfig.designWidth;
            let designHeight = startupLoadingConfig.designHeight;
            if (!designWidth || !designHeight) {
                return 1;
            }
            if (startupLoadingConfig.scaleMode === "FIXED_WIDTH") {
                return width / designWidth;
            }
            if (startupLoadingConfig.scaleMode === "FIXED_HEIGHT") {
                return height / designHeight;
            }
            return Math.min(width / designWidth, height / designHeight);
        }

        function getStyleWidth(style, scale) {
            if (style.horizontalMarginRatio !== undefined) {
                return width * (1 - style.horizontalMarginRatio * 2);
            }
            if (style.widthRatio !== undefined) {
                return width * style.widthRatio;
            }
            return style.width * scale;
        }

        function getBottomCenterRect(style, scale) {
            let rectWidth = getStyleWidth(style, scale);
            let rectHeight = style.heightRatio !== undefined ? height * style.heightRatio : style.height * scale;
            let bottom = style.bottomRatio !== undefined ? height * style.bottomRatio : style.bottom * scale;
            return {
                x: (width - rectWidth) / 2,
                y: height - bottom - rectHeight,
                width: rectWidth,
                height: rectHeight,
            };
        }

        function updateCoverUvs() {
            let imageAspect = image.width / image.height;
            let canvasAspect = width / height;
            let u0 = 0;
            let u1 = 1;
            let v0 = 0;
            let v1 = 1;

            if (imageAspect > canvasAspect) {
                u0 = (1 - canvasAspect / imageAspect) / 2;
                u1 = 1 - u0;
            } else if (imageAspect < canvasAspect) {
                v0 = (1 - imageAspect / canvasAspect) / 2;
                v1 = 1 - v0;
            }

            gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
                u0, v0, u1, v0, u0, v1,
                u0, v1, u1, v0, u1, v1,
            ]), gl.STATIC_DRAW);
        }

        function drawCover(texture) {
            gl.useProgram(textureProgram);
            gl.bindTexture(gl.TEXTURE_2D, texture);

            gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, rectVertices(0, 0, width, height), gl.STREAM_DRAW);
            gl.enableVertexAttribArray(texturePosition);
            gl.vertexAttribPointer(texturePosition, 2, gl.FLOAT, false, 0, 0);

            gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
            gl.enableVertexAttribArray(textureUv);
            gl.vertexAttribPointer(textureUv, 2, gl.FLOAT, false, 0, 0);

            gl.drawArrays(gl.TRIANGLES, 0, 6);
        }

        function drawDigit(digit, x, y, size, color) {
            let segments = [
                [1, 0, 3, 1],
                [4, 1, 1, 3],
                [4, 5, 1, 3],
                [1, 8, 3, 1],
                [0, 5, 1, 3],
                [0, 1, 1, 3],
                [1, 4, 3, 1],
            ];
            let digitSegments = [
                [0, 1, 2, 3, 4, 5],
                [1, 2],
                [0, 1, 6, 4, 3],
                [0, 1, 2, 3, 6],
                [5, 6, 1, 2],
                [0, 5, 6, 2, 3],
                [0, 5, 4, 3, 2, 6],
                [0, 1, 2],
                [0, 1, 2, 3, 4, 5, 6],
                [0, 1, 2, 3, 5, 6],
            ][digit];

            for (let i = 0; i < digitSegments.length; i++) {
                let segment = segments[digitSegments[i]];
                drawRect(x + segment[0] * size, y + segment[1] * size, segment[2] * size, segment[3] * size, color);
            }
        }

        function drawPercentSign(x, y, size, color) {
            drawRect(x, y + size, size, size, color);
            drawRect(x + size * 3, y + size * 7, size, size, color);
            drawRect(x + size * 3, y + size * 2, size, size, color);
            drawRect(x + size * 2, y + size * 3, size, size, color);
            drawRect(x + size, y + size * 4, size, size, color);
            drawRect(x, y + size * 5, size, size, color);
        }

        function drawPercent(progress, rect, style, scale) {
            let percentText = String(Math.round(progress * 100));
            let fontSize = style.fontSizeRatio !== undefined ? height * style.fontSizeRatio : style.fontSize * scale;
            let size = fontSize / 9;
            let charWidth = size * 5;
            let gap = size * 2;
            let totalWidth = percentText.length * charWidth + percentText.length * gap + charWidth;
            let x = rect.x + (rect.width - totalWidth) / 2;
            const y = rect.y + (rect.height - fontSize) / 2;
            let color = hexToColor(style.color, 0.92);

            for (let i = 0; i < percentText.length; i++) {
                drawDigit(Number(percentText[i]), x, y, size, color);
                x += charWidth + gap;
            }
            drawPercentSign(x, y, size, color);
        }

        function drawProgressBar(progress, rect, style, scale) {
            let padding = style.paddingRatio !== undefined ? height * style.paddingRatio : style.padding * scale;
            let innerX = rect.x + padding;
            let innerY = rect.y + padding;
            let innerWidth = Math.max(0, rect.width - padding * 2);
            let innerHeight = Math.max(0, rect.height - padding * 2);

            drawRect(rect.x, rect.y, rect.width, rect.height, [0.22, 0.26, 0.3, 1.0]);
            drawRect(innerX, innerY, innerWidth * progress, innerHeight, hexToColor(style.backgroundColor, 1.0));
        }

        function drawProgress(progress) {
            let scale = getLoadingScale();
            let barStyle = startupLoadingConfig.barConfig.style;
            let textStyle = startupLoadingConfig.textConfig.style;
            let barRect = getBottomCenterRect(barStyle, scale);
            let textRect = getBottomCenterRect(textStyle, scale);

            drawProgressBar(progress, barRect, barStyle, scale);
            drawPercent(progress, textRect, textStyle, scale);
        }

        function onWindowResize() {
            if (window.innerWidth <= 0 || window.innerHeight <= 0) return;
            if (width === window.innerWidth && height === window.innerHeight) return;
            width = window.innerWidth;
            height = window.innerHeight;
            // 横竖屏切换后宽高可能互换，需要按新尺寸判断两倍缓冲区是否仍在设备限制内。
            const fitsDouble = width * 2 <= Math.min(maxSize, maxViewport[0]) &&
                height * 2 <= Math.min(maxSize, maxViewport[1]);
            const scale = fitsDouble ? 2 : 0.5;
            loadingCanvas.width = Math.max(1, Math.floor(width * scale));
            loadingCanvas.height = Math.max(1, Math.floor(height * scale));
            if (coverTexture) updateCoverUvs();
        }

        function drawLoading(progress, texture) {
            gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
            gl.clearColor(0, 0, 0, 1);
            gl.clear(gl.COLOR_BUFFER_BIT);

            if (texture) drawCover(texture);
            drawProgress(progress);

            gl.flush();
        }

        function clampProgress(progress) {
            if (typeof progress !== "number" || isNaN(progress)) {
                return 0;
            }
            return Math.max(0, Math.min(1, progress));
        }

        function show(onFirstFrame, onError) {
            if (disposed || frameId !== null) return;

            function drawFrame() {
                if (disposed) return;
                const now = Date.now();
                const firstFrame = lastRenderTime === null;
                // Show 0% first, even when the cover was already cached.
                const texture = firstFrame ? null : coverTexture;
                // Unity initialization can block JS; resume smoothly instead of jumping over missed frames.
                const deltaSeconds = firstFrame ? 0 : Math.min((now - lastRenderTime) / 1000, 0.05);
                lastRenderTime = now;
                const finishing = onFinished !== null;
                // Leave the first 100% draw on screen for a full frame before handoff.
                const lastFrameWasComplete = currentProgress === 1;
                const diff = targetProgress - currentProgress;
                // Ease the speed as well as the position, keeping it continuous across progress callbacks.
                const desiredSpeed = Math.min(finishing ? 1 : 0.22, diff / (finishing ? 0.18 : 0.9));
                progressSpeed += (desiredSpeed - progressSpeed) * (1 - Math.exp(-deltaSeconds / 0.15));
                currentProgress += Math.min(diff, progressSpeed * deltaSeconds);
                if (targetProgress - currentProgress < (finishing ? 0.001 : 0.0001)) currentProgress = targetProgress;

                try {
                    drawLoading(currentProgress, texture);
                } catch (error) {
                    frameId = null;
                    const phase = firstFrame ? "first frame" : (finishing ? "handoff to Unity" : "loading");
                    const reason = error && (error.message || error.errMsg) || String(error);
                    const stack = error && typeof error.stack === "string" ? error.stack : "";
                    const detail = stack && !stack.includes(reason) ? reason + "\n" + stack : stack || reason;
                    onError(new Error(
                        "Loading WebGL draw failed (" + phase + ", " + Math.round(currentProgress * 100) + "%): " + detail
                    ));
                    return;
                }
                if (firstFrame) onFirstFrame();
                if (finishing && lastFrameWasComplete) {
                    frameId = null;
                    onFinished();
                    return;
                }
                frameId = requestAnimationFrame(drawFrame);
            }

            frameId = requestAnimationFrame(drawFrame);
        }

        function updateProgress() {
            // Completion belongs to finish(), after Unity has successfully started.
            const progress = dataProgressWeight * dataProgress + (1 - dataProgressWeight) * unityProgress;
            targetProgress = Math.max(targetProgress, Math.min(0.99, progress));
        }

        window.addEventListener("resize", onWindowResize);
        return {
            show: show,
            hide: function () {
                if (disposed) {
                    return;
                }

                disposed = true;
                window.removeEventListener("resize", onWindowResize);
                image.onload = null;
                image.onerror = null;
                if (frameId !== null) {
                    cancelAnimationFrame(frameId);
                    frameId = null;
                }
                gl.deleteBuffer(vertexBuffer);
                gl.deleteBuffer(uvBuffer);
                gl.deleteProgram(colorProgram);
                gl.deleteProgram(textureProgram);
                if (coverTexture) {
                    gl.deleteTexture(coverTexture);
                }
                remoteDataPreparer.dispose();
            },
            downloadData: function (url) {
                const preparation = remoteDataPreparer.prepare(url, {
                    onCacheHit: function () {
                        dataProgressWeight = 0;
                    },
                    onProgress: function (loaded, total) {
                        if (total > 0) {
                            dataProgress = Math.max(dataProgress, clampProgress(loaded / total));
                            updateProgress();
                        }
                    },
                });
                return {
                    url: preparation.url,
                    ready: preparation.ready.then(function () {
                        dataProgress = 1;
                        updateProgress();
                    }),
                };
            },
            setUnityProgress: function (progress) {
                unityProgress = Math.max(unityProgress, clampProgress(progress));
                updateProgress();
            },
            finish: function (callback) {
                onFinished = callback;
                targetProgress = 1;
            },
        };
    }

    module.exports = { createStartupLoading };
    // Legacy Runtime require() returns the value of the last expression in the script.
    return module.exports;
})(typeof module === "undefined" ? {} : module);
