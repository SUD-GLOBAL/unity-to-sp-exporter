require("./api-bridge.js");
require("./unity_adapter.js");
require("./sud-wasm-startup.js");

window.ENVIRONMENT_IS_PTHREAD = true;

// 下面这行的 Unity 版本号在导出时由插件写入。
console.log("[SUD] Unity Version: $UNITY_VERSION");

document.URL = "http://localhost/";

let _onScreenCanvas = document.createElement("canvas");
_onScreenCanvas.id = "glcanvas";
document.body.appendChild(_onScreenCanvas);

_onScreenCanvas.width = window.innerWidth;
_onScreenCanvas.height = window.innerHeight;

const useRemoteResources = $USE_REMOTE_RESOURCES;
const useRemoteData = useRemoteResources && $USE_REMOTE_DATA;

let startupLoading = null;
if (useRemoteData) {
    const { createStartupLoading } = require("./startup_loading.js");
    startupLoading = createStartupLoading({
        coverUrl: "$STARTUP_LOADING_COVER_URL",
        dataFile: { md5: "$DATA_FILE_MD5", size: $DATA_FILE_SIZE },
    });
}

let predownloadManager = useRemoteResources ? require("./predownload.js") : null;

// Unity Instance Configuration
let buildUrl = "Build/";
let loaderUrl = buildUrl + "$LOADER_FILENAME";
let config = {
    // For remote .data, the 100% frame releases Unity's main loop.
    preMainLoop: function () { return !useRemoteData; },
    dataUrl: "$DATA_URL",
    frameworkUrl: buildUrl + "$FRAMEWORK_FILENAME",
    codeUrl: buildUrl + "$CODE_FILENAME",
    streamingAssetsUrl: predownloadManager ? predownloadManager.streamingAssetsUrl : "StreamingAssets",
    wasmBinary: buildUrl + "$CODE_FILENAME",
    devicePixelRatio: 1,
    instantiateWasm: function (imports, successCallback) {
        return WebAssembly.instantiateFromFile(this.codeUrl, imports)
            .then(function (output) {
                console.log(" instantiate success.");
                try {
                    successCallback(output.instance);
                } catch (e) {
                    console.error("Error inside successCallback: " + e);
                    console.error(e.stack);
                }
            })
            .catch(function (e) {
                console.log(" instantiateFromFile failed, e=" + e);
            });
    },
    unityFileSystemInit: function () {
        console.warn("[SUD] UnityEngine.PlayerPrefs data will be lost when the game exits. Use SUD LocalStorage or FileSystemManager for persistent data.");
    },
    UnityFileSystem: {
        init: function () {
            console.warn("[SUD] UnityEngine.PlayerPrefs data will be lost when the game exits. Use SUD LocalStorage or FileSystemManager for persistent data.");
        },
    },
};

function failStartup(error) {
    const message = error && (error.message || error.errMsg) || String(error);
    console.error("[SUD] Unity startup failed: " + message);
    startupLoading?.hide();
    startupLoading = null;
    predownloadManager = null;
}

async function startUnity() {
    try {
        require("./" + loaderUrl);
        let dataReady = Promise.resolve();
        if (startupLoading) {
            const data = startupLoading.downloadData(config.dataUrl);
            config.dataUrl = data.url;
            dataReady = data.ready;
        }
        if (predownloadManager) {
            Promise.all([dataReady, predownloadManager.ready])
                .then(() => predownloadManager?.start())
                .catch(error => console.error("[SUDPredownload] start failed", error));
        }
        const unityReady = window.createUnityInstance(_onScreenCanvas, config, (progress) => {
            console.log("progress", 100 * progress + "%");
            if (startupLoading) {
                startupLoading.setUnityProgress(progress);
            }
        });
        const [, unityInstance] = await Promise.all([dataReady, unityReady]);
        predownloadManager?.setUnityReady();
        startupLoading?.finish(() => {
            startupLoading.hide();
            startupLoading = null;
            // The loader copies config into Module; the running player reads its hook here.
            delete unityInstance.Module.preMainLoop;
        });
    } catch (error) {
        failStartup(error);
    }
}

if (startupLoading) {
    let startTimer;
    try {
        // Let Runtime present the first Loading frame before the Unity loader starts.
        startupLoading.show(
            () => { startTimer = setTimeout(startUnity, 0); },
            error => {
                clearTimeout(startTimer);
                failStartup(error);
            }
        );
    } catch (error) {
        failStartup(error);
    }
} else {
    startUnity();
}
