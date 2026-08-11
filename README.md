<div align="center">
  <img src="./assets/wali-judge-icon-v2.png" width="128" alt="Wali Judge 图标">
  <h1>Wali Judge 2.0</h1>
  <p>面向 C++ 教学与日常测试的 Windows 本地判题系统</p>
</div>

## 项目简介

Wali Judge 是一个无需数据库、无需 Python 或 Node.js 的轻量 C++ 判题系统。它使用本机 `g++` 真实编译和运行代码，适合课堂教学、阶段测试、算法练习以及离线机房环境。

所有题目统一保存在完整题库中，用户可以创建自己的题目分组，并从题库中自由勾选题目。同一道题可以加入多个分组，分组不会移动、复制或删除原题。

## 主要功能

- 真实 `g++` 编译与 Windows 隔离运行
- 支持 AC、WA、TLE、MLE、RE、CE 判定
- 逐测试点显示评测结果、CPU 用时和内存占用
- 支持自定义输入的编译运行模式
- 内置代码编辑器、语法高亮、自动缩进和括号补全
- 完整题库搜索与用户自定义分组
- 每题独立计时及 AC 自动停止
- 作答代码自动保存到浏览器和本地磁盘
- 支持 Markdown 题面及独立测试点文件
- Windows 一键安装、自动检测或安装 GCC
- 无需管理员权限，日常使用无需联网

## 快速开始

### 普通用户

1. 下载并完整解压项目文件夹。
2. 双击 `一键安装并启动.bat`。
3. 安装器会检测本机的 Dev-C++、Code::Blocks、MinGW 或其他 `g++`。
4. 安装完成后，从桌面打开 `Wali Judge 2.0`。

如果没有检测到编译器，安装器会通过 Windows `winget` 安装 WinLibs GCC，这一步需要联网。

### 开发运行

已有 `g++` 时，可直接运行：

```text
启动判题系统.bat
```

服务默认打开 `http://127.0.0.1:8088`。如果端口被占用，会依次尝试 8089～8098。

## 添加题目

每道题对应 `problems/` 下的一个文件夹：

```text
problems/
  my-problem/
    config.txt
    statement.md
    1.in
    1.out
    2.in
    2.out
```

`config.txt` 示例：

```ini
title=我的新题
time_limit=1000
memory_limit=262144
show_diff=1
```

- `title`：题目显示名称
- `time_limit`：时间限制，单位为毫秒
- `memory_limit`：内存限制，单位为 KB
- `show_diff`：WA 时是否显示首个差异，`1` 为显示

测试点必须从 `1.in`、`1.out` 开始连续编号。题目文件夹建议使用英文和数字，中文标题写入 `config.txt`。

## 项目结构

```text
assets/                 应用图标等资源
problems/               题面、配置和测试点
server/                 C++ 判题服务源码
web/                    前端页面、样式与交互逻辑
judge_server.exe        预编译的判题服务
WaliJudge.Install.ps1   一键安装脚本
WaliJudge.Start.ps1     启动与编译脚本
groups.json             默认题目分组
```

## 技术说明

判题服务使用 C++11 和 Winsock 实现。提交后，系统会调用 `g++ -O2 -std=c++14` 编译代码，再通过 Windows Job Object 限制子进程的 CPU 时间、内存和进程数量。输出比较会忽略行尾空格和末尾多余空行。

本项目只在本机 `127.0.0.1` 提供服务。学生作答保存在 `saves/` 中，该目录已加入 `.gitignore`，不会被意外提交到仓库。

更完整的安装、使用和出题说明请查看 [使用说明.md](./使用说明.md)。

## 运行环境

- Windows 10 / Windows 11
- 支持 C++14 的 `g++`
- 现代浏览器（Chrome、Edge 等）

