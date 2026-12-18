# unity-to-sp-exporter

用于将 Unity WebGL 项目导出为 SUD 小游戏。版本变更请阅读 [更新记录](CHANGELOG.md)。

## 安装指南

使用 Unity 引擎创建或打开游戏工程，在 Unity Editor 菜单栏选择 `Window > Package Manager`，点击 `+ > Add package from git URL...`，输入本仓库的 Git 地址即可。
如：https://github.com/SUD-GLOBAL/unity-to-sp-exporter.git

插件菜单、导出窗口、提示和错误信息会跟随 Unity 编辑器语言，支持英语（默认）、简体中文、繁体中文、日语和韩语。切换编辑器语言后，请重启 Unity 以加载对应的插件翻译。

查看 `Runtime/SUD.cs` 可浏览 `OpenPass.SUD` 的公开方法、参数和接口注释。

业务代码可直接调用 `OpenPass.SUD`。使用自定义 asmdef 的业务程序集，在 Assembly Definition References 中引用 `Sud.UnityExporter.Runtime`；已配置的项目保留原有引用。如果业务程序集开启了 Override References，且使用了 DLL 中的参数或返回类型，还需在 Precompiled References 中选择 `SUD.dll`。
