import { App, Plugin, Notice } from "obsidian";
import { AideeSyncSettingTab } from "./settings";
import type { AideeSyncSettings } from "./settings";
import { AideeSyncer } from "./sync";
import { DEFAULT_SETTINGS } from "./settings";

export default class AideeSyncPlugin extends Plugin {
  settings!: AideeSyncSettings;
  syncer!: AideeSyncer;
  intervalId: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new AideeSyncSettingTab(this.app, this));
    this.syncer = new AideeSyncer(this.app, this.settings, () =>
      this.saveSettings()
    );

    this.addRibbonIcon("sync", "Aidee Sync", async () => {
      try {
        await this.syncer.syncAll();
        new Notice("Aidee 同步完成");
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        new Notice(`同步失败: ${msg}`);
      }
    });

    if (this.settings.token) {
      this.startPolling();
    }
  }

  startPolling(): void {
    if (this.intervalId) {
      window.clearInterval(this.intervalId);
    }
    this.intervalId = window.setInterval(async () => {
      try {
        await this.syncer.syncAll();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        new Notice(`Aidee 同步失败: ${msg}`);
      }
    }, this.settings.syncIntervalSeconds * 1000) as unknown as number;
  }

  onunload(): void {
    if (this.intervalId) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  async loadSettings(): Promise<void> {
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(await this.loadData()),
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
