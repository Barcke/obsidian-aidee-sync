/**
 * Aidee API 封装
 * Base URL: 认证服务 https://imapi.ideamake.cn/authentication-server
 *          业务服务 https://imapi.ideamake.cn/aidee-server
 *
 * 桌面端使用 Node.js https 模块，完全绕过 CORS；
 * 移动端使用 Obsidian requestUrl（因移动端无 Node 环境）。
 */
import { requestUrl, Platform } from "obsidian";

// 桌面端使用 Node https（esbuild 会将其 external，运行时由 Electron 提供）
const https = typeof require !== "undefined" ? require("https") : null;

const AUTH_BASE = "https://imapi.ideamake.cn/authentication-server";
const AIDEE_BASE = "https://imapi.ideamake.cn/aidee-server";

/** aidee-server 鉴权请求头（必须小写，与网关/代理兼容） */
const IM_TOKEN_HEADER = "im-token";

interface HttpRequestParams {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** Node https 请求实现（仅桌面端） */
async function httpRequestViaNode(
  params: HttpRequestParams
): Promise<{ json: any; text: string }> {
  if (!https) throw new Error("Node https 不可用");
  const url = new URL(params.url);
  const method = (params.method || "GET").toUpperCase();
  const headers = params.headers ?? {};
  const body = params.body;

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: url.hostname,
        port: 443,
        path: url.pathname + url.search,
        method,
        headers: {
          ...headers,
          ...(body && { "Content-Length": Buffer.byteLength(body, "utf8") }),
        },
      },
      (res: import("http").IncomingMessage) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: any;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ json, text });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body, "utf8");
    req.end();
  });
}

const LOG_PREFIX = "[AideeSync]";

/** 统一 HTTP 请求入口：桌面用 Node https，移动用 requestUrl */
async function httpRequest(
  params: HttpRequestParams
): Promise<{ json: any; text: string }> {
  const shortUrl = params.url.replace(/^https?:\/\/[^/]+/, "");
  console.log(`${LOG_PREFIX} HTTP ${(params.method || "GET").toUpperCase()} ${shortUrl}`);
  try {
    let res: { json: any; text: string };
    if (Platform.isDesktopApp && https) {
      res = await httpRequestViaNode(params);
    } else {
      const r = await requestUrl(params);
      res = { json: await r.json, text: r.text };
    }
    const code = res?.json?.code;
    const msg = res?.json?.msg;
    if (code !== 200) {
      console.warn(`${LOG_PREFIX} 响应异常 code=${code} msg=${msg}`, res?.json);
      console.warn(`${LOG_PREFIX} 完整响应`, res?.text);
    } else {
      console.log(`${LOG_PREFIX} 响应正常 code=200`);
    }
    return res;
  } catch (e) {
    console.error(`${LOG_PREFIX} 请求失败 ${shortUrl}`, e);
    throw e;
  }
}

const DEFAULT_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36"
};

/** 构建访问 aidee-server 时的请求头（必须带 IM-TOKEN） */
function headersWithToken(token: string): Record<string, string> {
  const t = String(token ?? "").trim();
  if (!t) throw new Error("请先登录");
  return { ...DEFAULT_HEADERS, [IM_TOKEN_HEADER]: t };
}

export interface ApiResponse<T> {
  code: number;
  msg: string;
  data: T;
}

export interface FolderItem {
  id: string;
  name: string;
}

/** 单个总结版本（来自 RecordingSummaryVO） */
export interface SummaryItem {
  id: number;
  title: string;
  content: string;
  templateName?: string;
  version?: number;
}

/** 与 RecordingTextVO 对应：时间为秒（与库表 start_duration / end_duration 一致） */
export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  /** 展示用讲话人（姓名或「讲话人N」） */
  speaker: string;
  text: string;
}

export interface SyncRecord {
  id: string;
  title: string;
  /** 主总结（优先 infiknowledge abstract，否则 ai_summary） */
  content: string;
  folderId: string;
  folderName: string;
  createdAt: number;
  /** 其他总结版本（多模板/多版本） */
  summaries?: SummaryItem[];
  /** 转写段落（按时间排序） */
  transcriptSegments?: TranscriptSegment[];
}

/**
 * 发送验证码
 */
export async function sendVerificationCode(phone: string): Promise<boolean> {
  const url = `${AUTH_BASE}/unified/auth/verification?phone=${encodeURIComponent(phone)}&client=AIDEE`;
  const res = await httpRequest({ url, method: "GET", headers: DEFAULT_HEADERS });
  const json = res.json as ApiResponse<unknown>;
  if (json.code !== 200) {
    throw new Error(json.msg || "发送验证码失败");
  }
  return true;
}

/**
 * 登录，返回 token
 */
export async function login(
  phone: string,
  verificationCode: string
): Promise<string> {
  const url = `${AUTH_BASE}/unified/auth/login`;
  const res = await httpRequest({
    url,
    method: "POST",
    headers: DEFAULT_HEADERS,
    body: JSON.stringify({
      phone,
      verificationCode,
      authType: "PHONE_AUTH",
      clientId: "AIDEE",
      platform: "AIDEE",
    }),
  });
  const json = res.json as ApiResponse<string | { token?: string; accessToken?: string }>;
  if (json.code !== 200) {
    throw new Error(json.msg || "登录失败");
  }
  const data = json.data;
  if (typeof data === "string" && data) return data;
  if (data && typeof data === "object") {
    const t = (data as { token?: string; accessToken?: string }).token ?? (data as { token?: string; accessToken?: string }).accessToken;
    if (t) return t;
  }
  throw new Error("登录成功但未返回 token");
}

/**
 * 获取文件夹列表
 * 真实路径: GET /recording-groups/user/all
 * Controller: RecordingGroupController.getUserGroups()
 * 响应: Result<List<RecordingGroupVO>>，RecordingGroupVO: id(Long), groupName, code, description, userId, recordingCount, sort, createdAt, updatedAt
 */
export async function getFolderList(token: string): Promise<FolderItem[]> {
  const url = `${AIDEE_BASE}/recording-groups/user/all`;
  console.log(`${LOG_PREFIX} getFolderList 开始`);
  const res = await httpRequest({
    url,
    method: "GET",
    headers: headersWithToken(token),
  });
  const json = res.json as ApiResponse<FolderItem[]>;
  if (json.code !== 200) {
    throw new Error(json.msg || "获取文件夹列表失败");
  }

  // RecordingGroupVO 返回 id(number), groupName, code，映射为 FolderItem
  const raw = json.data as unknown;
  if (!Array.isArray(raw)) {
    console.warn(`${LOG_PREFIX} getFolderList 返回非数组`, raw);
    return [];
  }
  console.log(`${LOG_PREFIX} getFolderList 成功 共 ${raw.length} 个文件夹`);
  return raw.map((item: { id?: number; code?: string; groupName?: string }) => ({
    id: String(item.code ?? item.id ?? ""),
    name: item.groupName ?? "未命名",
  }));
}

/** RecordingWithSyncVO 与后端 cn.ideamake.aidee.pojo.vo.RecordingWithSyncVO 对应 */
interface RecordingWithSyncVO {
  id?: number;
  code?: string;
  title?: string;
  aiSummary?: string;
  transcript?: string;
  recordingsGroupCode?: string;
  createdAt?: string; // LocalDateTime 序列化为 ISO-8601 字符串
}

/** IdeamakePage 与后端 cn.ideamake.common.response.IdeamakePage 对应 */
interface IdeamakePage<T> {
  list?: T[];
  total?: number;
  size?: number;
  current?: number;
  pages?: number;
}

const RECENT_RECORDS_LIMIT = 100;

/** getIncrementRecords 返回值：需同步的记录 + 本批最大 createdAt（用于更新 lastSyncTime） */
export interface GetIncrementRecordsResult {
  records: SyncRecord[];
  maxFetchedCreatedAt: number;
}

/** Obsidian 侧「未分类」目录名（与录音分组无 recordingsGroupCode 的条目对应） */
export const UNCATEGORIZED_FOLDER_NAME = "未分类";

export interface GetIncrementRecordsOptions {
  /**
   * true：不传 recordingsGroupCode，仅保留服务端返回中「无分组」的录音（归入未分类）
   */
  uncategorizedOnly?: boolean;
}

/**
 * 获取指定文件夹最近 N 条录音，客户端按 lastSyncTime 过滤增量
 * GET /recordings?page=1&limit=100&orderBy=created_at&orderDirection=desc&recordingsGroupCode=xxx
 */
export async function getIncrementRecords(
  token: string,
  lastSyncTime: number,
  folderId: string,
  folderName: string,
  options?: GetIncrementRecordsOptions
): Promise<GetIncrementRecordsResult> {
  const params = new URLSearchParams();
  params.set("page", "1");
  params.set("limit", String(RECENT_RECORDS_LIMIT));
  params.set("orderBy", "created_at");
  params.set("orderDirection", "desc");
  if (folderId && !options?.uncategorizedOnly) {
    params.set("recordingsGroupCode", folderId);
  }

  const url = `${AIDEE_BASE}/recordings?${params.toString()}`;
  console.log(`${LOG_PREFIX} getIncrementRecords`, {
    folderId,
    folderName,
    lastSyncTime,
    uncategorizedOnly: options?.uncategorizedOnly,
  });
  const res = await httpRequest({
    url,
    method: "GET",
    headers: headersWithToken(token),
  });
  const json = res.json as ApiResponse<IdeamakePage<RecordingWithSyncVO>>;
  if (json.code !== 200) {
    throw new Error(json.msg || "获取录音列表失败");
  }

  const pageData = json.data as IdeamakePage<RecordingWithSyncVO>;
  const records = pageData?.list ?? [];
  const result = [] as SyncRecord[];
  let maxFetchedCreatedAt = lastSyncTime;

  const uncategorized = options?.uncategorizedOnly === true;
  const resolvedFolderName = uncategorized ? UNCATEGORIZED_FOLDER_NAME : folderName;

  for (const r of records) {
    if (uncategorized) {
      const gc = r.recordingsGroupCode;
      if (gc != null && String(gc).trim() !== "") continue;
    }

    const content = r.aiSummary ?? r.transcript ?? "";
    const createdAt = parseCreatedAt(r.createdAt);
    if (createdAt > maxFetchedCreatedAt) maxFetchedCreatedAt = createdAt;
    if (lastSyncTime > 0 && createdAt <= lastSyncTime) continue;
    result.push({
      id: String(r.code ?? r.id ?? ""),
      title: r.title ?? "未命名",
      content: content,
      folderId: uncategorized ? "" : (r.recordingsGroupCode ?? folderId),
      folderName: resolvedFolderName,
      createdAt,
    });
  }

  console.log(`${LOG_PREFIX} getIncrementRecords 返回 ${result.length}/${records.length} 条，maxFetchedCreatedAt=${maxFetchedCreatedAt}`);
  return { records: result, maxFetchedCreatedAt };
}

/**
 * 批量获取录音标题与总结（优先 infiknowledge abstract，否则 ai_summary）
 * POST /recordings/batch-abstract
 */
export async function batchGetRecordingAbstract(
  token: string,
  recordingCodes: string[]
): Promise<Map<string, { title: string; summary: string }>> {
  if (recordingCodes.length === 0) return new Map();
  const url = `${AIDEE_BASE}/recordings/batch-abstract`;
  console.log(`${LOG_PREFIX} batchGetRecordingAbstract 开始`, {
    codesCount: recordingCodes.length,
    codes: recordingCodes.slice(0, 5),
    body: recordingCodes,
  });
  const res = await httpRequest({
    url,
    method: "POST",
    headers: headersWithToken(token),
    body: JSON.stringify(recordingCodes),
  });
  const json = res.json as ApiResponse<Array<{ recordingCode?: string; title?: string; summary?: string }>>;
  if (json.code !== 200) {
    console.error(`${LOG_PREFIX} batchGetRecordingAbstract 失败`, json);
    throw new Error(json.msg || "获取录音总结失败");
  }
  const list = json.data ?? [];
  console.log(`${LOG_PREFIX} batchGetRecordingAbstract 成功 返回 ${list.length} 条`);
  const map = new Map<string, { title: string; summary: string }>();
  for (const item of list) {
    const code = item.recordingCode;
    if (code) {
      map.set(code, {
        title: item.title ?? "未命名",
        summary: item.summary ?? "",
      });
    }
  }
  return map;
}

/**
 * 根据录音 code 获取历史总结列表
 * GET /recordings/summaries/recording/{recordingCode}
 */
export async function getSummariesByRecordingCode(
  token: string,
  recordingCode: string
): Promise<Array<{ id: number; title?: string; templateName?: string; version?: number }>> {
  const url = `${AIDEE_BASE}/recordings/summaries/recording/${encodeURIComponent(recordingCode)}`;
  console.log(`${LOG_PREFIX} getSummariesByRecordingCode`, { recordingCode });
  const res = await httpRequest({ url, method: "GET", headers: headersWithToken(token) });
  const json = res.json as ApiResponse<Array<{ id?: number; title?: string; templateName?: string; version?: number }>>;
  if (json.code !== 200) {
    throw new Error(json.msg || "获取总结列表失败");
  }
  const raw = json.data ?? [];
  return raw.map((r) => ({
    id: r.id ?? 0,
    title: r.title ?? "",
    templateName: r.templateName,
    version: r.version,
  }));
}

/**
 * 根据总结 ID 获取完整内容
 * GET /recordings/summaries/{id}
 */
/** 每页请求条数（偏大可减少请求次数；服务端可能再按上限截断） */
const TRANSCRIPT_PAGE_LIMIT = 500;
/** 防止接口异常时死循环 */
const TRANSCRIPT_MAX_PAGES = 5000;

/**
 * 分页拉取录音转写段落（GET /recordings/text/page），轮询直至无数据或已取满 total/pages。
 *
 * 结束条件（任一满足即停）：
 * - 本页 list 为空；
 * - 已累积条数 >= 响应中的 total（若存在且有效）；
 * - 当前页码 >= 响应中的 pages（若存在且有效）；
 * - 达到 TRANSCRIPT_MAX_PAGES 保护上限。
 *
 * 注意：不能用「本页条数 < 请求的 limit」作为结束条件——服务端可能固定每页最多 100 条，
 * 会导致长转写只拉取第一页。
 */
export async function fetchRecordingTranscriptSegments(
  token: string,
  recordingCode: string
): Promise<TranscriptSegment[]> {
  const code = String(recordingCode ?? "").trim();
  if (!code) return [];

  const all: TranscriptSegment[] = [];
  let page = 1;

  while (page <= TRANSCRIPT_MAX_PAGES) {
    const params = new URLSearchParams();
    params.set("recordingCode", code);
    params.set("page", String(page));
    params.set("limit", String(TRANSCRIPT_PAGE_LIMIT));
    params.set("orderBy", "start_duration");
    params.set("orderDirection", "asc");

    const url = `${AIDEE_BASE}/recordings/text/page?${params.toString()}`;
    console.log(`${LOG_PREFIX} fetchRecordingTranscriptSegments`, { recordingCode: code, page });
    const res = await httpRequest({ url, method: "GET", headers: headersWithToken(token) });
    const json = res.json as ApiResponse<IdeamakePage<RecordingTextVORaw>>;

    if (json.code !== 200) {
      console.warn(`${LOG_PREFIX} 转写段落拉取失败`, json.msg);
      break;
    }

    const pageData = json.data as IdeamakePage<RecordingTextVORaw>;
    const list = pageData?.list ?? [];

    if (list.length === 0) {
      console.log(`${LOG_PREFIX} fetchRecordingTranscriptSegments 本页无数据，结束`, {
        recordingCode: code,
        page,
        totalSegments: all.length,
      });
      break;
    }

    for (const row of list) {
      const speaker =
        row.speakerName?.trim() ||
        row.spearkId?.trim() ||
        row.speakerId?.trim() ||
        "—";
      all.push({
        startSec: row.startDuration ?? 0,
        endSec: row.endDuration ?? 0,
        speaker,
        text: row.text ?? "",
      });
    }

    const total =
      pageData?.total != null ? Number(pageData.total) : Number.NaN;
    const pages =
      pageData?.pages != null ? Number(pageData.pages) : Number.NaN;

    if (Number.isFinite(total) && total > 0 && all.length >= total) {
      console.log(`${LOG_PREFIX} fetchRecordingTranscriptSegments 已达 total`, {
        recordingCode: code,
        page,
        total,
        totalSegments: all.length,
      });
      break;
    }
    if (Number.isFinite(pages) && pages > 0 && page >= pages) {
      console.log(`${LOG_PREFIX} fetchRecordingTranscriptSegments 已达末页 pages`, {
        recordingCode: code,
        page,
        pages,
        totalSegments: all.length,
      });
      break;
    }

    page += 1;
  }

  if (page > TRANSCRIPT_MAX_PAGES) {
    console.warn(`${LOG_PREFIX} fetchRecordingTranscriptSegments 达到页数上限`, {
      recordingCode: code,
      maxPages: TRANSCRIPT_MAX_PAGES,
      totalSegments: all.length,
    });
  }

  return all;
}

/** HTTP 层原始段落（字段名与 JSON 序列化一致，camelCase） */
interface RecordingTextVORaw {
  text?: string;
  spearkId?: string;
  speakerId?: string;
  speakerName?: string;
  startDuration?: number;
  endDuration?: number;
}

export async function getSummaryById(
  token: string,
  summaryId: number
): Promise<{ title: string; content: string; templateName?: string; version?: number }> {
  const url = `${AIDEE_BASE}/recordings/summaries/${summaryId}`;
  console.log(`${LOG_PREFIX} getSummaryById`, { summaryId });
  const res = await httpRequest({ url, method: "GET", headers: headersWithToken(token) });
  const json = res.json as ApiResponse<{
    title?: string;
    content?: string;
    template?: { name?: string };
    version?: number;
  }>;
  if (json.code !== 200) {
    throw new Error(json.msg || "获取总结详情失败");
  }
  const d = json.data ?? {};
  return {
    title: d.title ?? "",
    content: d.content ?? "",
    templateName: d.template?.name,
    version: d.version,
  };
}

/**
 * 为录音记录补全总结：使用 batch-abstract 获取最佳总结，可选拉取多总结数据
 * batch-abstract 或 summaries 接口失败时自动降级，使用录音自带的 aiSummary
 * @param fetchMultiple 是否拉取多模板/多版本的总结（会增加 API 调用）
 * @param fetchTranscript 是否拉取转写段落（/recordings/text/page）
 */
export async function enrichRecordsWithSummaries(
  token: string,
  records: SyncRecord[],
  fetchMultiple = true,
  fetchTranscript = false
): Promise<SyncRecord[]> {
  if (records.length === 0) return [];
  console.log(`${LOG_PREFIX} enrichRecordsWithSummaries 开始`, {
    recordsCount: records.length,
    fetchMultiple,
    fetchTranscript,
    codes: records.map((r) => r.id).slice(0, 5),
  });

  const codes = records.map((r) => r.id);
  let abstractMap = new Map<string, { title: string; summary: string }>();
  try {
    abstractMap = await batchGetRecordingAbstract(token, codes);
  } catch (e) {
    console.warn(`${LOG_PREFIX} batchGetRecordingAbstract 失败，使用录音自带 content`, e);
  }

  const enriched: SyncRecord[] = [];

  for (const record of records) {
    const abstractInfo = abstractMap.get(record.id);
    const mainContent = abstractInfo?.summary ?? record.content;

    const summaries: SummaryItem[] = [];
    if (fetchMultiple) {
      try {
        const list = await getSummariesByRecordingCode(token, record.id);
        for (const item of list) {
          try {
            const detail = await getSummaryById(token, item.id);
            if (detail.content) {
              summaries.push({
                id: item.id,
                title: detail.title || item.title || `总结 v${detail.version ?? item.version ?? ""}`,
                content: detail.content,
                templateName: detail.templateName ?? item.templateName,
                version: detail.version ?? item.version,
              });
            }
          } catch {
            // 单条总结详情获取失败则跳过
          }
        }
      } catch {
        // 总结列表获取失败则跳过该录音的多总结
      }
    }

    let transcriptSegments: TranscriptSegment[] | undefined;
    if (fetchTranscript) {
      try {
        const segs = await fetchRecordingTranscriptSegments(token, record.id);
        transcriptSegments = segs.length > 0 ? segs : undefined;
      } catch (e) {
        console.warn(`${LOG_PREFIX} 拉取转写段落失败 recording=${record.id}`, e);
      }
    }

    enriched.push({
      ...record,
      content: mainContent,
      title: abstractInfo?.title ?? record.title,
      summaries: summaries.length > 0 ? summaries : undefined,
      transcriptSegments,
    });
  }

  return enriched;
}

/**
 * 仅补全转写段落（不调用 batch-abstract / 多总结）
 */
export async function enrichRecordsWithTranscriptOnly(
  token: string,
  records: SyncRecord[]
): Promise<SyncRecord[]> {
  if (records.length === 0) return [];
  const out: SyncRecord[] = [];
  for (const record of records) {
    try {
      const segs = await fetchRecordingTranscriptSegments(token, record.id);
      out.push({
        ...record,
        transcriptSegments: segs.length > 0 ? segs : undefined,
      });
    } catch (e) {
      console.warn(`${LOG_PREFIX} enrichRecordsWithTranscriptOnly 失败 ${record.id}`, e);
      out.push(record);
    }
  }
  return out;
}

/** 解析 RecordingWithSyncVO.createdAt：支持 ISO 字符串、时间戳、LocalDateTime 数组 [y,m,d,h,min,s] */
function parseCreatedAt(
  v: string | number | number[] | undefined
): number {
  if (v == null) return Date.now();
  if (typeof v === "number") return v;
  if (typeof v === "string") return new Date(v).getTime();
  if (Array.isArray(v) && v.length >= 6) {
    const [y, m, d, h = 0, min = 0, s = 0] = v;
    return new Date(y, (m ?? 1) - 1, d ?? 1, h, min, s).getTime();
  }
  return Date.now();
}
