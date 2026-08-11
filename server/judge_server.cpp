// ===================================================================
//  轻量本地判题服务 (Windows)
//  依赖：只需要 g++（学生的 Dev-C++ / Code::Blocks / MinGW 都自带）
//  功能：
//    1) 提交评测：编译并对每个测试点运行，给出 AC/WA/TLE/RE/CE。
//    2) 编译运行：用自定义输入运行一次，返回 stdout/stderr/退出码/用时。
//  用 C++11 编写，兼容较老版本的 g++。
// ===================================================================
#include <winsock2.h>
#include <windows.h>
#include <string>
#include <vector>
#include <fstream>
#include <sstream>
#include <algorithm>
#include <map>
#include <cstdio>
#include <cstdint>
#include <cctype>
#include <functional>

#ifdef _MSC_VER
#pragma comment(lib, "ws2_32.lib")
#endif

static const DWORD RUN_TIME_LIMIT = 5000;      // “编译运行”自测的时间上限
static const size_t OUTPUT_CAP = 200000;       // 返回给前端的输出上限（字节）
static const int DEFAULT_MEMORY_LIMIT_KB = 262144;
static const int MAX_WA_DIFFS = 3;
static double g_timeScale = 1.0;               // settings.txt 可用 time_scale=1.5 覆盖

// ---------------- 基础工具 ----------------
static std::string readFile(const std::string& path) {
    std::ifstream f(path.c_str(), std::ios::binary);
    if (!f) return std::string();
    std::ostringstream ss; ss << f.rdbuf();
    return ss.str();
}
static bool fileExists(const std::string& path) {
    DWORD a = GetFileAttributesA(path.c_str());
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}
static void writeFile(const std::string& path, const std::string& data) {
    std::ofstream f(path.c_str(), std::ios::binary);
    f.write(data.data(), (std::streamsize)data.size());
}
static std::string capText(const std::string& s) {
    if (s.size() <= OUTPUT_CAP) return s;
    return s.substr(0, OUTPUT_CAP) + "\n...（输出过长，已截断）";
}

static std::string replaceAll(std::string s, const std::string& from, const std::string& to) {
    if (from.empty()) return s;
    size_t p = 0;
    while ((p = s.find(from, p)) != std::string::npos) {
        s.replace(p, from.size(), to); p += to.size();
    }
    return s;
}

// 截断 UTF-8 文本时不切断多字节字符。
static std::string capUtf8(const std::string& s, size_t limit) {
    if (s.size() <= limit) return s;
    size_t n = limit;
    while (n > 0 && ((unsigned char)s[n] & 0xC0) == 0x80) --n;
    return s.substr(0, n) + "...";
}

static std::string urlDecode(const std::string& s) {
    std::string out; out.reserve(s.size());
    for (size_t i = 0; i < s.size(); ++i) {
        if (s[i] == '%' && i + 2 < s.size()) {
            auto hex = [](char c)->int{
                if (c>='0'&&c<='9') return c-'0';
                if (c>='a'&&c<='f') return c-'a'+10;
                if (c>='A'&&c<='F') return c-'A'+10;
                return 0;
            };
            out += (char)(hex(s[i+1])*16 + hex(s[i+2])); i += 2;
        } else if (s[i] == '+') out += ' ';
        else out += s[i];
    }
    return out;
}

// 从 application/x-www-form-urlencoded 的 body 中取某个字段
static std::string formGet(const std::string& body, const std::string& key) {
    size_t i = 0;
    while (i <= body.size()) {
        size_t amp = body.find('&', i);
        std::string pair = (amp == std::string::npos) ? body.substr(i) : body.substr(i, amp - i);
        size_t eq = pair.find('=');
        std::string k = (eq == std::string::npos) ? pair : pair.substr(0, eq);
        if (k == key) return urlDecode(eq == std::string::npos ? std::string() : pair.substr(eq + 1));
        if (amp == std::string::npos) break;
        i = amp + 1;
    }
    return std::string();
}

// 校验题目 id 合法（防路径穿越）：只允许字母数字 . _ -，且不含 ".."
static bool isSafeId(const std::string& s) {
    if (s.empty() || s.size() > 128) return false;
    if (s.find("..") != std::string::npos) return false;
    for (unsigned char c : s)
        if (!(isalnum(c) || c == '-' || c == '_' || c == '.')) return false;
    return true;
}

static std::string jsonEscape(const std::string& s) {
    std::string o; o.reserve(s.size()+16);
    for (char c : s) {
        switch (c) {
            case '"':  o += "\\\""; break;
            case '\\': o += "\\\\"; break;
            case '\n': o += "\\n"; break;
            case '\r': o += "\\r"; break;
            case '\t': o += "\\t"; break;
            default:
                if ((unsigned char)c < 0x20) { char b[8]; sprintf(b, "\\u%04x", c); o += b; }
                else o += c;
        }
    }
    return o;
}

// 归一化输出：去掉行尾空白与末尾空行、统一换行（标准 OJ 逐行忽略行尾空白）
static std::string normalize(const std::string& s) {
    std::vector<std::string> lines; std::string cur;
    for (char c : s) {
        if (c == '\r') continue;
        if (c == '\n') { lines.push_back(cur); cur.clear(); }
        else cur += c;
    }
    lines.push_back(cur);
    for (auto& l : lines) {
        size_t e = l.find_last_not_of(" \t");
        l = (e == std::string::npos) ? std::string() : l.substr(0, e + 1);
    }
    while (!lines.empty() && lines.back().empty()) lines.pop_back();
    std::string out;
    for (size_t i = 0; i < lines.size(); ++i) { if (i) out += '\n'; out += lines[i]; }
    return out;
}

// ---------------- 运行子进程（Job Object + CPU/内存限制） ----------------
struct RunResult {
    bool started, timedOut, memExceeded;
    DWORD exitCode, cpuMs, wallMs, peakKB, startError;
};

static HANDLE openFileRetry(const std::string& path, DWORD access, DWORD creation,
                            SECURITY_ATTRIBUTES* sa) {
    for (int attempt = 0; attempt < 6; ++attempt) {
        HANDLE h = CreateFileA(path.c_str(), access,
            FILE_SHARE_READ | FILE_SHARE_DELETE, sa, creation, FILE_ATTRIBUTE_NORMAL, NULL);
        if (h != INVALID_HANDLE_VALUE) return h;
        DWORD e = GetLastError();
        if (e != ERROR_ACCESS_DENIED && e != ERROR_SHARING_VIOLATION) break;
        Sleep(40);
    }
    return INVALID_HANDLE_VALUE;
}

static DWORD processCpuMs(HANDLE process) {
    FILETIME createTime, exitTime, kernelTime, userTime;
    if (!GetProcessTimes(process, &createTime, &exitTime, &kernelTime, &userTime)) return 0;
    ULARGE_INTEGER k, u;
    k.LowPart = kernelTime.dwLowDateTime; k.HighPart = kernelTime.dwHighDateTime;
    u.LowPart = userTime.dwLowDateTime;   u.HighPart = userTime.dwHighDateTime;
    ULONGLONG ms = (k.QuadPart + u.QuadPart) / 10000ULL;
    return ms > 0xFFFFFFFFULL ? 0xFFFFFFFFUL : (DWORD)ms;
}

static DWORD jobPeakKB(HANDLE job) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION info; ZeroMemory(&info, sizeof(info));
    if (!job || !QueryInformationJobObject(job, JobObjectExtendedLimitInformation,
                                            &info, sizeof(info), NULL)) return 0;
    SIZE_T kb = info.PeakProcessMemoryUsed / 1024;
    return kb > 0xFFFFFFFFULL ? 0xFFFFFFFFUL : (DWORD)kb;
}

static bool drainJobMessages(HANDLE port) {
    if (!port) return false;
    bool exceeded = false;
    DWORD msg = 0; ULONG_PTR key = 0; LPOVERLAPPED ov = NULL;
    while (GetQueuedCompletionStatus(port, &msg, &key, &ov, 0)) {
        if (msg == JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT || msg == JOB_OBJECT_MSG_JOB_MEMORY_LIMIT)
            exceeded = true;
    }
    return exceeded;
}

static DWORD effectiveTimeLimit(int configuredMs) {
    double scaled = configuredMs * g_timeScale;
    if (scaled < 1.0) scaled = 1.0;
    if (scaled > 4294967000.0) scaled = 4294967000.0;
    return (DWORD)(scaled + 0.5);
}

static RunResult runProcess(const std::string& exePath, const std::string& inFile,
                            const std::string& outFile, DWORD timeLimitMs,
                            const std::string& errFile = std::string(),
                            int memoryLimitKB = DEFAULT_MEMORY_LIMIT_KB) {
    RunResult r; ZeroMemory(&r, sizeof(r));

    SECURITY_ATTRIBUTES sa; sa.nLength = sizeof(sa); sa.bInheritHandle = TRUE; sa.lpSecurityDescriptor = NULL;
    HANDLE hIn = openFileRetry(inFile.empty() ? "NUL" : inFile, GENERIC_READ, OPEN_EXISTING, &sa);
    HANDLE hOut = openFileRetry(outFile, GENERIC_WRITE, CREATE_ALWAYS, &sa);
    bool sepErr = !errFile.empty();
    HANDLE hErr = sepErr ? openFileRetry(errFile, GENERIC_WRITE, CREATE_ALWAYS, &sa) : hOut;
    if (hIn == INVALID_HANDLE_VALUE || hOut == INVALID_HANDLE_VALUE || hErr == INVALID_HANDLE_VALUE) {
        r.startError = GetLastError();
        if (hIn != INVALID_HANDLE_VALUE) CloseHandle(hIn);
        if (hOut != INVALID_HANDLE_VALUE) CloseHandle(hOut);
        if (sepErr && hErr != INVALID_HANDLE_VALUE) CloseHandle(hErr);
        return r;
    }

    HANDLE job = CreateJobObjectA(NULL, NULL);
    HANDLE port = CreateIoCompletionPort(INVALID_HANDLE_VALUE, NULL, 0, 1);
    if (!job) {
        r.startError = GetLastError();
        CloseHandle(hIn); CloseHandle(hOut); if (sepErr) CloseHandle(hErr);
        if (port) CloseHandle(port);
        return r;
    }

    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits; ZeroMemory(&limits, sizeof(limits));
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    if (memoryLimitKB > 0) {
        limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        limits.ProcessMemoryLimit = (SIZE_T)memoryLimitKB * 1024;
    }
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
        r.startError = GetLastError();
        CloseHandle(job); if (port) CloseHandle(port);
        CloseHandle(hIn); CloseHandle(hOut); if (sepErr) CloseHandle(hErr);
        return r;
    }
    if (port) {
        JOBOBJECT_ASSOCIATE_COMPLETION_PORT assoc;
        assoc.CompletionKey = job; assoc.CompletionPort = port;
        if (!SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation,
                                     &assoc, sizeof(assoc))) {
            CloseHandle(port); port = NULL; // 峰值内存兜底仍可用
        }
    }

    STARTUPINFOA si; ZeroMemory(&si, sizeof(si)); si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = hIn; si.hStdOutput = hOut; si.hStdError = hErr;
    PROCESS_INFORMATION pi; ZeroMemory(&pi, sizeof(pi));

    BOOL ok = FALSE;
    for (int attempt = 0; attempt < 6; ++attempt) {
        std::string cmd = "\"" + exePath + "\"";
        std::vector<char> cmdBuf(cmd.begin(), cmd.end()); cmdBuf.push_back('\0');
        ok = CreateProcessA(NULL, cmdBuf.data(), NULL, NULL, TRUE,
                            CREATE_SUSPENDED | CREATE_NO_WINDOW, NULL, NULL, &si, &pi);
        if (ok) break;
        r.startError = GetLastError();
        if (r.startError != ERROR_ACCESS_DENIED && r.startError != ERROR_SHARING_VIOLATION) break;
        Sleep(40);
    }
    CloseHandle(hIn); CloseHandle(hOut); if (sepErr) CloseHandle(hErr);
    if (!ok) { CloseHandle(job); if (port) CloseHandle(port); return r; }

    if (!AssignProcessToJobObject(job, pi.hProcess) || ResumeThread(pi.hThread) == (DWORD)-1) {
        r.startError = GetLastError();
        TerminateProcess(pi.hProcess, 1); WaitForSingleObject(pi.hProcess, 2000);
        CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
        CloseHandle(job); if (port) CloseHandle(port);
        return r;
    }

    r.started = true;
    DWORD start = GetTickCount();
    ULONGLONG wallLimit64 = std::max<ULONGLONG>((ULONGLONG)timeLimitMs * 10ULL, 4000ULL);
    DWORD wallLimit = wallLimit64 > 0xFFFFFFFEULL ? 0xFFFFFFFEUL : (DWORD)wallLimit64;
    while (true) {
        DWORD w = WaitForSingleObject(pi.hProcess, 15);
        r.wallMs = GetTickCount() - start;
        r.cpuMs = processCpuMs(pi.hProcess);
        r.peakKB = std::max(r.peakKB, jobPeakKB(job));
        if (drainJobMessages(port)) r.memExceeded = true;
        if (w == WAIT_OBJECT_0) break;
        if (w == WAIT_FAILED) { r.startError = GetLastError(); break; }
        if (r.memExceeded) break;
        if (r.cpuMs > timeLimitMs || r.wallMs > wallLimit) { r.timedOut = true; break; }
    }

    if (r.timedOut || r.memExceeded || r.startError) {
        TerminateJobObject(job, 1);
        WaitForSingleObject(pi.hProcess, 2000);
    }
    r.cpuMs = std::max(r.cpuMs, processCpuMs(pi.hProcess));
    r.peakKB = std::max(r.peakKB, jobPeakKB(job));
    if (drainJobMessages(port)) r.memExceeded = true;
    GetExitCodeProcess(pi.hProcess, &r.exitCode);
    // 部分旧系统不投递内存消息，以“异常退出且接近上限”作为兜底。
    if (!r.memExceeded && r.exitCode != 0 && memoryLimitKB > 0
        && r.peakKB >= (DWORD)((ULONGLONG)memoryLimitKB * 98ULL / 100ULL))
        r.memExceeded = true;

    CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
    CloseHandle(job); if (port) CloseHandle(port);
    return r;
}

// 编译用户代码，返回是否成功；msg 为编译器输出，exePath 为产物路径
static bool compileCode(const std::string& code, std::string& msg, std::string& exePath,
                        bool* wasCached = NULL) {
    CreateDirectoryA("_work", NULL);
    std::string src = "_work/sol.cpp", exe = "_work/sol.exe", cerr = "_work/cerr.txt";
    static size_t lastHash = 0;
    static std::string lastCode;
    size_t codeHash = std::hash<std::string>()(code);
    exePath = exe; msg.clear();
    if (wasCached) *wasCached = false;
    if (codeHash == lastHash && code == lastCode && fileExists(exe)) {
        if (wasCached) *wasCached = true;
        return true;
    }
    DeleteFileA(exe.c_str());
    writeFile(src, code);
    // -static：把 libstdc++ / libgcc / libwinpthread 等运行库全部静态打包进 exe，
    //   彻底不依赖机器 PATH 上的 DLL——避免学生机器装了多套 MinGW 导致的
    //   “运行时加载到不匹配 DLL 而随机崩溃”问题（首次运行的杀软扫描由下面的预热运行吸收）。
    // -Wl,--stack,268435456：把栈扩大到 256MB，和主流 OJ 一致，避免深递归误崩溃。
    std::string cmd = "g++ -O2 -std=c++14 -static -Wl,--stack,268435456 \""
                    + src + "\" -o \"" + exe + "\" 2> \"" + cerr + "\"";
    int rc = system(cmd.c_str());
    msg = readFile(cerr);
    msg = replaceAll(msg, "_work/sol.cpp", "sol.cpp");
    msg = replaceAll(msg, "_work\\sol.cpp", "sol.cpp");
    bool ok = rc == 0 && fileExists(exe);
    if (ok) { lastHash = codeHash; lastCode = code; }
    return ok;
}

// ---------------- 题库读取 ----------------
struct Problem {
    std::string id, title, group;
    int timeLimit, memoryLimitKB, cases;
    bool showDiff;
};

static void parseConfig(const std::string& text, std::string& title, int& timeLimit,
                        int& memoryLimitKB, bool& showDiff, std::string& group) {
    std::istringstream ss(text); std::string line;
    while (std::getline(ss, line)) {
        while (!line.empty() && (line.back()=='\r'||line.back()=='\n')) line.pop_back();
        size_t eq = line.find('=');
        if (eq == std::string::npos) continue;
        std::string k = line.substr(0, eq), v = line.substr(eq + 1);
        auto trim = [](std::string& s){
            size_t a = s.find_first_not_of(" \t"); size_t b = s.find_last_not_of(" \t");
            s = (a==std::string::npos)? std::string() : s.substr(a, b-a+1);
        };
        trim(k); trim(v);
        if (k == "title") title = v;
        else if (k == "group") group = v;
        else if (k == "time_limit") timeLimit = atoi(v.c_str());
        else if (k == "memory_limit") memoryLimitKB = atoi(v.c_str());
        else if (k == "show_diff") showDiff = (v != "0" && v != "false" && v != "off");
    }
    if (timeLimit <= 0) timeLimit = 1000;
    if (memoryLimitKB <= 0) memoryLimitKB = DEFAULT_MEMORY_LIMIT_KB;
}
static int countCases(const std::string& id) {
    int n = 0;
    for (int i = 1; i <= 200; ++i) {
        std::string out = "problems/" + id + "/" + std::to_string(i) + ".out";
        if (fileExists(out)) n = i; else break;
    }
    return n;
}
static std::vector<Problem> listProblems() {
    std::vector<Problem> res;
    WIN32_FIND_DATAA fd;
    HANDLE h = FindFirstFileA("problems\\*", &fd);
    if (h == INVALID_HANDLE_VALUE) return res;
    do {
        if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
        std::string name = fd.cFileName;
        if (name == "." || name == "..") continue;
        if (!isSafeId(name)) continue;
        Problem p; p.id = name; p.title = name; p.group = "常规题库"; p.timeLimit = 1000;
        p.memoryLimitKB = DEFAULT_MEMORY_LIMIT_KB; p.showDiff = true;
        std::string cfg = readFile("problems/" + name + "/config.txt");
        if (!cfg.empty()) parseConfig(cfg, p.title, p.timeLimit, p.memoryLimitKB, p.showDiff, p.group);
        if (p.group.empty()) p.group = "常规题库";
        p.cases = countCases(name);
        res.push_back(p);
    } while (FindNextFileA(h, &fd));
    FindClose(h);
    std::sort(res.begin(), res.end(), [](const Problem&a, const Problem&b){ return a.id < b.id; });
    return res;
}

// 题单与题库是叠加关系：题目始终存在于总题库，题单只保存题目 ID 的引用。
// 首次使用时，把旧 config.txt 中的非“常规题库”标记迁移成一个可编辑题单；
// 一旦用户保存，就以根目录 groups.json 为准。
static std::string defaultGroupsJson() {
    std::vector<Problem> ps = listProblems();
    std::map<std::string, std::vector<std::string> > seeded;
    for (size_t i = 0; i < ps.size(); ++i) {
        if (!ps[i].group.empty() && ps[i].group != "常规题库")
            seeded[ps[i].group].push_back(ps[i].id);
    }
    std::string j = "{\"version\":1,\"groups\":[";
    size_t groupIndex = 0;
    for (std::map<std::string, std::vector<std::string> >::const_iterator it = seeded.begin();
         it != seeded.end(); ++it, ++groupIndex) {
        if (groupIndex) j += ",";
        j += "{\"id\":\"seed-" + std::to_string(groupIndex + 1)
           + "\",\"name\":\"" + jsonEscape(it->first) + "\",\"problemIds\":[";
        for (size_t k = 0; k < it->second.size(); ++k) {
            if (k) j += ",";
            j += "\"" + jsonEscape(it->second[k]) + "\"";
        }
        j += "]}";
    }
    j += "]}";
    return j;
}

static bool problemExists(const std::string& id) {
    return isSafeId(id) && fileExists("problems/" + id + "/config.txt");
}

struct LineDiff {
    bool found, expectedMissing, actualMissing;
    int line;
    std::string expected, actual;
};

static LineDiff firstLineDiff(const std::string& expected, const std::string& actual) {
    std::vector<std::string> a, b; std::string cur;
    std::istringstream sa(expected), sb(actual);
    while (std::getline(sa, cur)) a.push_back(cur);
    while (std::getline(sb, cur)) b.push_back(cur);
    if (expected.empty()) a.clear();
    if (actual.empty()) b.clear();
    size_t n = std::max(a.size(), b.size());
    LineDiff d; d.found = false; d.expectedMissing = d.actualMissing = false; d.line = 0;
    for (size_t i = 0; i < n; ++i) {
        bool am = i >= a.size(), bm = i >= b.size();
        if (am || bm || a[i] != b[i]) {
            d.found = true; d.line = (int)i + 1;
            d.expectedMissing = am; d.actualMissing = bm;
            d.expected = am ? std::string() : capUtf8(a[i], 200);
            d.actual = bm ? std::string() : capUtf8(b[i], 200);
            break;
        }
    }
    return d;
}

// ---------------- 提交评测 ----------------
static std::string judge(const std::string& id, const std::string& code) {
    int timeLimit = 1000, memoryLimitKB = DEFAULT_MEMORY_LIMIT_KB;
    bool showDiff = true; std::string title = id, group;
    std::string cfg = readFile("problems/" + id + "/config.txt");
    if (!cfg.empty()) parseConfig(cfg, title, timeLimit, memoryLimitKB, showDiff, group);
    int total = countCases(id);
    DWORD effectiveLimit = effectiveTimeLimit(timeLimit);

    std::string cmsg, exe; bool compileCached = false;
    if (!compileCode(code, cmsg, exe, &compileCached)) {
        return std::string("{\"compile_ok\":false,\"verdict\":\"CE\",\"compile_msg\":\"")
             + jsonEscape(cmsg) + "\",\"passed\":0,\"total\":" + std::to_string(total)
             + ",\"cases\":[]}";
    }

    // 预热运行一次（不计时不计分），避免冷启动误判 TLE
    if (total > 0) {
        std::string w1 = "problems/" + id + "/1.in";
        if (!fileExists(w1)) w1 = "";
        runProcess(exe, w1, "_work/warmup.txt", std::min<DWORD>(effectiveLimit, 1000),
                   std::string(), memoryLimitKB);
    }

    std::string cases = "[";
    int passed = 0, diffCount = 0; std::string overall = "AC";
    for (int i = 1; i <= total; ++i) {
        std::string inF  = "problems/" + id + "/" + std::to_string(i) + ".in";
        std::string ansF = "problems/" + id + "/" + std::to_string(i) + ".out";
        std::string outF = "_work/out.txt";
        if (!fileExists(inF)) inF = "";
        RunResult rr = runProcess(exe, inF, outF, effectiveLimit, std::string(), memoryLimitKB);

        std::string v, got, ans; LineDiff diff; diff.found = false;
        if (!rr.started)          v = "RE";
        else if (rr.memExceeded)  v = "MLE";
        else if (rr.timedOut)     v = "TLE";
        else if (rr.exitCode != 0)v = "RE";
        else {
            got = normalize(readFile(outF));
            ans = normalize(readFile(ansF));
            v = (got == ans) ? "AC" : "WA";
            if (v == "WA" && showDiff && diffCount < MAX_WA_DIFFS) {
                diff = firstLineDiff(ans, got); diffCount++;
            }
        }
        if (v == "AC") passed++;
        else if (overall == "AC") overall = v;

        if (i > 1) cases += ",";
        cases += "{\"id\":" + std::to_string(i) + ",\"verdict\":\"" + v
               + "\",\"time_ms\":" + std::to_string(rr.cpuMs)
               + ",\"wall_ms\":" + std::to_string(rr.wallMs)
               + ",\"memory_kb\":" + std::to_string(rr.peakKB);
        if (diff.found) {
            cases += ",\"diff\":{\"line\":" + std::to_string(diff.line)
                  + ",\"expected\":\"" + jsonEscape(diff.expected)
                  + "\",\"actual\":\"" + jsonEscape(diff.actual)
                  + "\",\"expected_missing\":" + (diff.expectedMissing ? "true" : "false")
                  + ",\"actual_missing\":" + (diff.actualMissing ? "true" : "false") + "}";
        }
        cases += "}";
    }
    cases += "]";
    if (total == 0) overall = "NO_CASE";

    return "{\"compile_ok\":true,\"verdict\":\"" + overall
        + "\",\"compile_msg\":" + (cmsg.empty() ? "\"\"" : ("\"" + jsonEscape(cmsg) + "\""))
        + ",\"passed\":" + std::to_string(passed)
        + ",\"total\":" + std::to_string(total)
        + ",\"time_limit\":" + std::to_string(timeLimit)
        + ",\"effective_time_limit\":" + std::to_string(effectiveLimit)
        + ",\"memory_limit\":" + std::to_string(memoryLimitKB)
        + ",\"compile_cached\":" + (compileCached ? "true" : "false")
        + ",\"cases\":" + cases + "}";
}

// ---------------- 编译运行（自定义输入自测） ----------------
static std::string runCustom(const std::string& code, const std::string& input) {
    std::string cmsg, exe; bool compileCached = false;
    if (!compileCode(code, cmsg, exe, &compileCached)) {
        return std::string("{\"compile_ok\":false,\"compile_msg\":\"") + jsonEscape(cmsg) + "\"}";
    }
    writeFile("_work/run_in.txt", input);
    // 预热一次，避免冷启动把用时算高
    DWORD effectiveLimit = effectiveTimeLimit((int)RUN_TIME_LIMIT);
    runProcess(exe, "_work/run_in.txt", "_work/warmup.txt", 1000,
               std::string(), DEFAULT_MEMORY_LIMIT_KB);
    RunResult rr = runProcess(exe, "_work/run_in.txt", "_work/run_out.txt",
                              effectiveLimit, "_work/run_err.txt", DEFAULT_MEMORY_LIMIT_KB);
    std::string out = capText(readFile("_work/run_out.txt"));
    std::string err = capText(readFile("_work/run_err.txt"));

    std::string status = !rr.started ? "RE" : (rr.memExceeded ? "MLE" :
                         (rr.timedOut ? "TLE" : (rr.exitCode != 0 ? "RE" : "OK")));
    return std::string("{\"compile_ok\":true")
        + ",\"compile_msg\":" + (cmsg.empty() ? "\"\"" : ("\"" + jsonEscape(cmsg) + "\""))
        + ",\"status\":\"" + status + "\""
        + ",\"timed_out\":" + (rr.timedOut ? "true" : "false")
        + ",\"exit_code\":" + std::to_string((int)rr.exitCode)
        + ",\"time_ms\":" + std::to_string(rr.cpuMs)
        + ",\"wall_ms\":" + std::to_string(rr.wallMs)
        + ",\"memory_kb\":" + std::to_string(rr.peakKB)
        + ",\"memory_limit\":" + std::to_string(DEFAULT_MEMORY_LIMIT_KB)
        + ",\"time_limit\":" + std::to_string((int)RUN_TIME_LIMIT)
        + ",\"effective_time_limit\":" + std::to_string(effectiveLimit)
        + ",\"compile_cached\":" + (compileCached ? "true" : "false")
        + ",\"stdout\":\"" + jsonEscape(out) + "\""
        + ",\"stderr\":\"" + jsonEscape(err) + "\"}";
}

// ---------------- HTTP ----------------
static void sendResp(SOCKET c, const std::string& status, const std::string& ctype, const std::string& body) {
    std::string h = "HTTP/1.1 " + status + "\r\nContent-Type: " + ctype
        + "\r\nContent-Length: " + std::to_string(body.size())
        + "\r\nConnection: close\r\nX-Content-Type-Options: nosniff"
        + "\r\nCache-Control: no-store, no-cache, must-revalidate, max-age=0"
        + "\r\nPragma: no-cache\r\nExpires: 0\r\n\r\n";
    send(c, h.data(), (int)h.size(), 0);
    size_t sent = 0;
    while (sent < body.size()) {
        int n = send(c, body.data() + sent, (int)std::min<size_t>(65536, body.size() - sent), 0);
        if (n <= 0) break;
        sent += n;
    }
}
static std::string recvRequest(SOCKET c) {
    std::string data; char buf[8192];
    size_t headerEnd = std::string::npos;
    while (headerEnd == std::string::npos) {
        int n = recv(c, buf, sizeof(buf), 0);
        if (n <= 0) return data;
        data.append(buf, n);
        headerEnd = data.find("\r\n\r\n");
        if (data.size() > (size_t)16 * 1024 * 1024) return std::string();
    }
    if (headerEnd == std::string::npos) return std::string();
    std::string lower = data.substr(0, headerEnd);
    std::string ll = lower; std::transform(ll.begin(), ll.end(), ll.begin(), ::tolower);
    size_t cl = 0; size_t p = ll.find("content-length:");
    if (p != std::string::npos) cl = (size_t)strtoul(lower.c_str() + p + 15, NULL, 10);
    if (cl > (size_t)16 * 1024 * 1024) return std::string();
    size_t need = headerEnd + 4 + cl;
    while (data.size() < need) {
        int n = recv(c, buf, sizeof(buf), 0);
        if (n <= 0) break;
        data.append(buf, n);
    }
    return data;
}

static std::string headerValue(const std::string& req, const std::string& wanted) {
    size_t end = req.find("\r\n\r\n");
    size_t pos = req.find("\r\n") + 2;
    std::string needle = wanted; std::transform(needle.begin(), needle.end(), needle.begin(), ::tolower);
    while (pos < end && pos != std::string::npos) {
        size_t next = req.find("\r\n", pos);
        std::string line = req.substr(pos, next - pos);
        size_t colon = line.find(':');
        if (colon != std::string::npos) {
            std::string name = line.substr(0, colon);
            std::transform(name.begin(), name.end(), name.begin(), ::tolower);
            if (name == needle) {
                std::string value = line.substr(colon + 1);
                size_t a = value.find_first_not_of(" \t"), b = value.find_last_not_of(" \t");
                return a == std::string::npos ? std::string() : value.substr(a, b - a + 1);
            }
        }
        if (next == std::string::npos) break;
        pos = next + 2;
    }
    return std::string();
}

// 浏览器跨站 POST 会携带 Origin；仅接受与当前 Host 一致的来源。
static bool isTrustedOrigin(const std::string& req) {
    std::string origin = headerValue(req, "origin");
    if (origin.empty()) return true; // 允许本机脚本/curl 调试
    std::string host = headerValue(req, "host");
    std::transform(origin.begin(), origin.end(), origin.begin(), ::tolower);
    std::transform(host.begin(), host.end(), host.begin(), ::tolower);
    return !host.empty() && origin == "http://" + host;
}
static std::string contentType(const std::string& path) {
    auto ends = [&](const char* e){ size_t n=strlen(e); return path.size()>=n && path.compare(path.size()-n,n,e)==0; };
    if (ends(".html")) return "text/html; charset=utf-8";
    if (ends(".css"))  return "text/css; charset=utf-8";
    if (ends(".js"))   return "application/javascript; charset=utf-8";
    if (ends(".json")) return "application/json; charset=utf-8";
    return "text/plain; charset=utf-8";
}

static void handle(SOCKET c) {
    std::string req = recvRequest(c);
    if (req.empty()) { closesocket(c); return; }

    size_t sp1 = req.find(' ');
    size_t sp2 = req.find(' ', sp1 + 1);
    if (sp1 == std::string::npos || sp2 == std::string::npos) { closesocket(c); return; }
    std::string method = req.substr(0, sp1);
    std::string path   = req.substr(sp1 + 1, sp2 - sp1 - 1);
    std::string query;
    size_t qm = path.find('?');
    if (qm != std::string::npos) { query = path.substr(qm + 1); path = path.substr(0, qm); }

    size_t he = req.find("\r\n\r\n");
    std::string body = (he == std::string::npos) ? "" : req.substr(he + 4);

    if (method == "POST" && !isTrustedOrigin(req)) {
        sendResp(c, "403 Forbidden", "application/json; charset=utf-8",
                 "{\"error\":\"cross-origin request blocked\"}");
        closesocket(c); return;
    }

    if (method == "GET" && (path == "/" || path == "/index.html")) {
        sendResp(c, "200 OK", "text/html; charset=utf-8", readFile("web/index.html"));
    }
    else if (method == "GET" && (path == "/style.css" || path == "/app.js")) {
        sendResp(c, "200 OK", contentType(path), readFile("web" + path));
    }
    else if (method == "GET" && path == "/api/problems") {
        std::vector<Problem> ps = listProblems();
        std::string j = "[";
        for (size_t i = 0; i < ps.size(); ++i) {
            if (i) j += ",";
            j += "{\"id\":\"" + jsonEscape(ps[i].id) + "\",\"title\":\"" + jsonEscape(ps[i].title)
               + "\",\"group\":\"" + jsonEscape(ps[i].group)
               + "\",\"time_limit\":" + std::to_string(ps[i].timeLimit)
               + ",\"effective_time_limit\":" + std::to_string(effectiveTimeLimit(ps[i].timeLimit))
               + ",\"memory_limit\":" + std::to_string(ps[i].memoryLimitKB)
               + ",\"cases\":" + std::to_string(ps[i].cases) + "}";
        }
        j += "]";
        sendResp(c, "200 OK", "application/json; charset=utf-8", j);
    }
    else if (method == "GET" && path == "/api/groups") {
        std::string data = readFile("groups.json");
        if (data.empty()) data = defaultGroupsJson();
        sendResp(c, "200 OK", "application/json; charset=utf-8", data);
    }
    else if (method == "POST" && path == "/api/groups") {
        std::string data = formGet(body, "data");
        size_t first = data.find_first_not_of(" \t\r\n");
        if (data.empty() || data.size() > 1024 * 1024 || first == std::string::npos || data[first] != '{') {
            sendResp(c, "400 Bad Request", "application/json; charset=utf-8",
                     "{\"ok\":false,\"error\":\"invalid group data\"}");
        } else {
            writeFile("groups.json", data);
            if (readFile("groups.json") != data)
                sendResp(c, "500 Internal Server Error", "application/json; charset=utf-8",
                         "{\"ok\":false,\"error\":\"save failed\"}");
            else
                sendResp(c, "200 OK", "application/json; charset=utf-8", "{\"ok\":true}");
        }
    }
    else if (method == "GET" && path == "/api/statement") {
        std::string id = formGet(query, "id");
        if (!problemExists(id)) {
            sendResp(c, "400 Bad Request", "text/plain; charset=utf-8", "无效的题目 ID");
            closesocket(c); return;
        }
        std::string md = readFile("problems/" + id + "/statement.md");
        if (md.empty()) md = "（本题暂无题面说明）";
        sendResp(c, "200 OK", "text/plain; charset=utf-8", md);
    }
    else if (method == "POST" && path == "/api/judge") {
        std::string id = formGet(body, "problem");
        std::string code = formGet(body, "code");
        if (!problemExists(id)) {
            sendResp(c, "400 Bad Request", "application/json; charset=utf-8",
                     "{\"compile_ok\":false,\"verdict\":\"INVALID\",\"compile_msg\":\"无效的题目 ID\",\"passed\":0,\"total\":0,\"cases\":[]}");
            closesocket(c); return;
        }
        sendResp(c, "200 OK", "application/json; charset=utf-8", judge(id, code));
    }
    else if (method == "POST" && path == "/api/run") {
        std::string code = formGet(body, "code");
        std::string input = formGet(body, "stdin");
        sendResp(c, "200 OK", "application/json; charset=utf-8", runCustom(code, input));
    }
    // 把某题当前代码持久化到硬盘 saves/<id>.cpp
    else if (method == "POST" && path == "/api/savecode") {
        std::string id = formGet(body, "problem");
        std::string code = formGet(body, "code");
        if (!problemExists(id)) sendResp(c, "400 Bad Request", "text/plain; charset=utf-8", "invalid id");
        else {
            CreateDirectoryA("saves", NULL); writeFile("saves/" + id + ".cpp", code);
            sendResp(c, "200 OK", "text/plain; charset=utf-8", "ok");
        }
    }
    // 读取某题保存的代码（不存在则返回空）
    else if (method == "GET" && path == "/api/loadcode") {
        std::string id = formGet(query, "id");
        if (!problemExists(id)) sendResp(c, "400 Bad Request", "text/plain; charset=utf-8", "invalid id");
        else sendResp(c, "200 OK", "text/plain; charset=utf-8", readFile("saves/" + id + ".cpp"));
    }
    else {
        sendResp(c, "404 Not Found", "text/plain; charset=utf-8", "Not Found");
    }
    closesocket(c);
}

static void loadSettings() {
    std::string text = readFile("settings.txt");
    std::istringstream ss(text); std::string line;
    while (std::getline(ss, line)) {
        size_t eq = line.find('=');
        if (eq == std::string::npos) continue;
        std::string k = line.substr(0, eq), v = line.substr(eq + 1);
        if (k == "time_scale") {
            double n = atof(v.c_str());
            if (n >= 1.0 && n <= 4.0) g_timeScale = n;
        }
    }
}

int main(int argc, char** argv) {
    SetConsoleOutputCP(65001);
    loadSettings();
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) { printf("WSAStartup failed\n"); return 1; }

    SOCKET srv = socket(AF_INET, SOCK_STREAM, 0);
    // Windows 上 SO_REUSEADDR 会允许两个判题服务同时占用同一端口，
    // 浏览器随后可能随机进入旧实例。独占端口后，新实例会自动尝试下一个端口。
    BOOL exclusive = TRUE;
    setsockopt(srv, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, (char*)&exclusive, sizeof(exclusive));

    int port = 0;
    for (int tryPort = 8088; tryPort <= 8098; ++tryPort) {
        sockaddr_in addr; ZeroMemory(&addr, sizeof(addr));
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = inet_addr("127.0.0.1");
        addr.sin_port = htons((u_short)tryPort);
        if (bind(srv, (sockaddr*)&addr, sizeof(addr)) == 0) { port = tryPort; break; }
    }
    if (port == 0) { printf("端口被占用，无法启动\n"); return 1; }
    listen(srv, 16);

    // 查询参数用于打破修复前浏览器留下的旧首页缓存；后续响应全部使用 no-store。
    std::string url = "http://127.0.0.1:" + std::to_string(port) + "/?v=20260811-cachefix";
    printf("\n  ============================================\n");
    printf("   轻量判题系统已启动\n");
    printf("   请在浏览器打开： %s\n", url.c_str());
    printf("   时间倍率： %.2f（可在 settings.txt 中设置 time_scale=1.5）\n", g_timeScale);
    printf("   （关闭本窗口即停止服务）\n");
    printf("  ============================================\n\n");
    bool noBrowser = argc > 1 && std::string(argv[1]) == "--no-browser";
    if (!noBrowser) {
        std::string openCmd = "start \"\" \"" + url + "\"";
        system(openCmd.c_str());
    }

    while (true) {
        SOCKET c = accept(srv, NULL, NULL);
        if (c == INVALID_SOCKET) continue;
        handle(c);
    }
    closesocket(srv);
    WSACleanup();
    return 0;
}
