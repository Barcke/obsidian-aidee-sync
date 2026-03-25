import { App, Notice, TFile } from "obsidian";
import type { AideeSyncSettings } from "./settings";
import {
  getFolderList,
  getIncrementRecords,
  enrichRecordsWithSummaries,
  enrichRecordsWithTranscriptOnly,
  UNCATEGORIZED_FOLDER_NAME,
  type SyncRecord,
  type SummaryItem,
} from "./api";

/**
 * 每条录音对应独立目录：
 *   {目标根}/{分组名}/{标题}-{recordingCode}/
 *     录音.md      — 入口与元数据、双向链接
 *     主总结.md    — batch-abstract / 主文案
 *     转写.md      — 分段：时间、讲话人、文本
 *     {模板名称 - 总结标题}.md — 多总结：文件名与正文标题均为「模板名称 - 总结标题」，重名时加 -{id}
 */

/** 文件名非法字符：/ \ : * ? " < > | */
const INVALID_CHARS = /[/\\:*?"<>|]/g;

const HUB_NOTE = "录音";
const MAIN_SUMMARY_NOTE = "主总结";
const TRANSCRIPT_NOTE = "转写";

/** 与固定笔记冲突时，多总结文件名需避开 */
const RESERVED_BASENAMES = new Set([
  HUB_NOTE,
  MAIN_SUMMARY_NOTE,
  TRANSCRIPT_NOTE,
]);

function sanitizeFileName(name: string): string {
  return name.replace(INVALID_CHARS, "_").trim() || "未命名";
}

function recordingDirName(record: SyncRecord): string {
  return `${sanitizeFileName(record.title)}-${record.id}`;
}

/** 时长展示：数据为「秒」（与 aidee RecordingText 一致） */
function formatTimeSeconds(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }
  return `${m}:${String(r).padStart(2, "0")}`;
}

function escapeTableCell(s: string): string {
  return (s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function transcriptToMarkdown(record: SyncRecord): string {
  const segments = record.transcriptSegments ?? [];
  if (!segments.length) {
    return "---\nkind: aidee-transcript\n---\n\n_暂无转写段落。_\n";
  }
  const header = "| 开始 | 结束 | 讲话人 | 内容 |\n| --- | --- | --- | --- |";
  const rows = segments.map(
    (seg) =>
      `| ${formatTimeSeconds(seg.startSec)} | ${formatTimeSeconds(seg.endSec)} | ${escapeTableCell(seg.speaker)} | ${escapeTableCell(seg.text)} |`
  );
  return `---\nkind: aidee-transcript\nsegments: ${segments.length}\n---\n\n${header}\n${rows.join("\n")}\n`;
}

/** 总结标题（不含模板前缀） */
function summaryTitleOnly(item: SummaryItem): string {
  const t = item.title?.trim();
  return t || "未命名总结";
}

/** 模板展示名（无则占位） */
function templateDisplayName(item: SummaryItem): string {
  const n = item.templateName?.trim();
  return n || "未命名模板";
}

/**
 * 文档标题与文件名语义：模板名称 - 总结标题
 * （与 vault 中显示一致；文件名经 sanitize）
 */
function summaryNoteTitle(item: SummaryItem): string {
  return `${templateDisplayName(item)} - ${summaryTitleOnly(item)}`;
}

/**
 * 多总结笔记文件名（不含 .md）：「模板名称 - 总结标题」经 sanitize；重名加 -{id}
 */
function allocateSummaryFileBase(
  item: SummaryItem,
  used: Set<string>
): string {
  let raw = sanitizeFileName(summaryNoteTitle(item)) || "未命名总结";
  if (RESERVED_BASENAMES.has(raw)) {
    raw = `${raw}-${item.id}`;
  }
  let candidate = raw;
  if (used.has(candidate)) {
    candidate = sanitizeFileName(`${summaryNoteTitle(item)}-${item.id}`) || `未命名总结-${item.id}`;
  }
  used.add(candidate);
  return candidate;
}

function summaryItemToMarkdown(
  record: SyncRecord,
  item: SummaryItem,
  fileBase: string
): string {
  const iso = new Date(record.createdAt).toISOString();
  const docTitle = summaryNoteTitle(item);
  const tmpl = templateDisplayName(item);
  const titleOnly = summaryTitleOnly(item);
  const lines = [
    "---",
    `recordingCode: ${record.id}`,
    `summaryId: ${item.id}`,
    `templateName: ${JSON.stringify(tmpl)}`,
    `summaryTitle: ${JSON.stringify(titleOnly)}`,
    `documentTitle: ${JSON.stringify(docTitle)}`,
    item.version != null ? `version: ${item.version}` : null,
    `noteFile: ${fileBase}`,
    `createdAt: ${iso}`,
    "kind: aidee-summary",
    "---",
    "",
    `# ${docTitle}`,
    "",
    item.content ?? "",
  ].filter((x) => x != null) as string[];
  return lines.join("\n");
}

function mainSummaryToMarkdown(record: SyncRecord): string {
  const iso = new Date(record.createdAt).toISOString();
  return [
    "---",
    `recordingCode: ${record.id}`,
    `createdAt: ${iso}`,
    "kind: aidee-main-summary",
    "---",
    "",
    `# ${MAIN_SUMMARY_NOTE}`,
    "",
    record.content ?? "",
  ].join("\n");
}

export interface SummaryLinkEntry {
  /** 无扩展名的文件名，用于 wikilink */
  fileBase: string;
  /** 与正文一级标题一致：模板名称 - 总结标题 */
  documentTitle: string;
}

function hubNoteMarkdown(
  record: SyncRecord,
  summaryLinks: SummaryLinkEntry[]
): string {
  const iso = new Date(record.createdAt).toISOString();
  const links: string[] = [
    `- [[${MAIN_SUMMARY_NOTE}]]`,
    `- [[${TRANSCRIPT_NOTE}]]`,
  ];
  for (const { fileBase, documentTitle } of summaryLinks) {
    links.push(`- [[${fileBase}]]（${documentTitle}）`);
  }

  return [
    "---",
    `id: ${record.id}`,
    `folderId: ${record.folderId}`,
    `folderName: ${record.folderName}`,
    `createdAt: ${iso}`,
    "type: aidee-recording",
    "---",
    "",
    `# ${record.title}`,
    "",
    "## 笔记结构",
    ...links,
    "",
  ].join("\n");
}

export class AideeSyncer {
  constructor(
    private app: App,
    private settings: AideeSyncSettings,
    private saveSettings: () => Promise<void>
  ) {}

  private async writeMarkdownFile(path: string, content: string): Promise<void> {
    const normalized = path.replace(/\\/g, "/");
    const existing = this.app.vault.getAbstractFileByPath(normalized);
    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, content);
      return;
    }
    const lastSlash = normalized.lastIndexOf("/");
    if (lastSlash > 0) {
      const dir = normalized.slice(0, lastSlash);
      const dirAbs = this.app.vault.getAbstractFileByPath(dir);
      if (!dirAbs) {
        await this.app.vault.createFolder(dir);
      }
    }
    await this.app.vault.create(normalized, content);
  }

  /**
   * 拉取增量、补全、写入磁盘；返回本批中更大的 createdAt 供更新游标
   */
  private async ingestRecords(
    records: SyncRecord[],
    groupFolderName: string,
    root: string,
    token: string,
    lastSyncTime: number
  ): Promise<number> {
    let recordsToSync = records;
    if (this.settings.syncEnrichSummaries) {
      recordsToSync = await enrichRecordsWithSummaries(
        token,
        records,
        this.settings.syncMultipleSummaries,
        this.settings.syncTranscript
      );
    } else if (this.settings.syncTranscript) {
      recordsToSync = await enrichRecordsWithTranscriptOnly(token, records);
    }

    let batchMax = lastSyncTime;

    for (const record of recordsToSync) {
      const groupPath = `${root}/${groupFolderName}`;
      const recDir = `${groupPath}/${recordingDirName(record)}`;

      const summariesForFiles =
        this.settings.syncEnrichSummaries && this.settings.syncMultipleSummaries
          ? record.summaries ?? []
          : [];

      const usedBasenames = new Set<string>();
      const summaryLinks: SummaryLinkEntry[] = summariesForFiles.map((s) => {
        const fileBase = allocateSummaryFileBase(s, usedBasenames);
        return { fileBase, documentTitle: summaryNoteTitle(s) };
      });

      await this.writeMarkdownFile(
        `${recDir}/${HUB_NOTE}.md`,
        hubNoteMarkdown(record, summaryLinks)
      );
      await this.writeMarkdownFile(
        `${recDir}/${MAIN_SUMMARY_NOTE}.md`,
        mainSummaryToMarkdown(record)
      );
      await this.writeMarkdownFile(
        `${recDir}/${TRANSCRIPT_NOTE}.md`,
        transcriptToMarkdown(record)
      );

      for (let i = 0; i < summariesForFiles.length; i++) {
        const s = summariesForFiles[i];
        const fileBase = summaryLinks[i]!.fileBase;
        await this.writeMarkdownFile(
          `${recDir}/${fileBase}.md`,
          summaryItemToMarkdown(record, s, fileBase)
        );
      }

      if (record.createdAt > batchMax) {
        batchMax = record.createdAt;
      }
    }

    return batchMax;
  }

  async syncAll(): Promise<void> {
    const { token, targetFolder, lastSyncTime } = this.settings;
    console.log("[AideeSync] syncAll 开始", {
      hasToken: !!token,
      targetFolder,
      lastSyncTime,
      syncEnrichSummaries: this.settings.syncEnrichSummaries,
      syncMultipleSummaries: this.settings.syncMultipleSummaries,
      syncTranscript: this.settings.syncTranscript,
    });
    if (!token) {
      throw new Error("请先登录");
    }

    try {
      const folders = await getFolderList(token);
      console.log("[AideeSync] 获取到文件夹数", folders.length);
      let maxCreatedAt = lastSyncTime;
      const root = targetFolder.trim() || "Aidee";

      for (const folder of folders) {
        console.log("[AideeSync] 处理文件夹", folder.name, folder.id);
        const { records, maxFetchedCreatedAt } = await getIncrementRecords(
          token,
          lastSyncTime,
          folder.id,
          folder.name
        );
        if (maxFetchedCreatedAt > maxCreatedAt) maxCreatedAt = maxFetchedCreatedAt;

        const batchMax = await this.ingestRecords(
          records,
          folder.name,
          root,
          token,
          lastSyncTime
        );
        if (batchMax > maxCreatedAt) maxCreatedAt = batchMax;
      }

      console.log("[AideeSync] 处理未分类录音");
      const { records: uncategorized, maxFetchedCreatedAt: maxUncat } =
        await getIncrementRecords(
          token,
          lastSyncTime,
          "",
          UNCATEGORIZED_FOLDER_NAME,
          { uncategorizedOnly: true }
        );
      if (maxUncat > maxCreatedAt) maxCreatedAt = maxUncat;
      const batchMaxUncat = await this.ingestRecords(
        uncategorized,
        UNCATEGORIZED_FOLDER_NAME,
        root,
        token,
        lastSyncTime
      );
      if (batchMaxUncat > maxCreatedAt) maxCreatedAt = batchMaxUncat;

      const newLastSyncTime =
        maxCreatedAt > lastSyncTime ? maxCreatedAt : Date.now();
      this.settings.lastSyncTime = newLastSyncTime;
      await this.saveSettings();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[AideeSync] syncAll 失败", e);
      if (
        msg.includes("401") ||
        msg.includes("token") ||
        msg.includes("登录")
      ) {
        this.settings.token = "";
        await this.saveSettings();
        new Notice("登录已过期，请重新登录");
      }
      throw e;
    }
  }
}
