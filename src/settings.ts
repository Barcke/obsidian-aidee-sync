import { App, PluginSettingTab, Setting, Notice } from "obsidian";
import type AideeSyncPlugin from "./main";
import { sendCode, doLogin } from "./auth";

export interface AideeSyncSettings {
  phone: string;
  token: string;
  lastSyncTime: number;
  syncIntervalSeconds: number;
  targetFolder: string;
  /** 是否同步多总结数据（不同模板/版本的总结），关闭可减少 API 调用 */
  syncMultipleSummaries: boolean;
  /** 是否补全总结（batch-abstract + 多总结），关闭则仅使用录音列表返回的 aiSummary，可避免接口异常 */
  syncEnrichSummaries: boolean;
  /** 是否同步转写段落（时间、讲话人、文本），调用 /recordings/text/page */
  syncTranscript: boolean;
}

export const DEFAULT_SETTINGS: AideeSyncSettings = {
  phone: "",
  token: "",
  lastSyncTime: 0,
  syncIntervalSeconds: 60,
  targetFolder: "Aidee",
  syncMultipleSummaries: true,
  syncEnrichSummaries: true,
  syncTranscript: true,
};

export class AideeSyncSettingTab extends PluginSettingTab {
  plugin: AideeSyncPlugin;
  countdownRemain = 0;
  countdownTimer: number | null = null;
  sendCodeBtnComponent: { setButtonText: (s: string) => void; setDisabled: (b: boolean) => void } | null = null;

  constructor(app: App, plugin: AideeSyncPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Aidee Sync 设置" });

    // 1. 手机号
    new Setting(containerEl)
      .setName("手机号")
      .setDesc("用于登录 Aidee 的手机号")
      .addText((text) =>
        text
          .setPlaceholder("请输入手机号")
          .setValue(this.plugin.settings.phone)
          .onChange(async (val) => {
            this.plugin.settings.phone = val;
            await this.plugin.saveSettings();
          })
      );

    // 2. 发送验证码
    new Setting(containerEl)
      .setName("发送验证码")
      .setDesc("点击发送验证码，60 秒内可重新发送")
      .addButton((btn) => {
        this.sendCodeBtnComponent = btn;
        return btn.setButtonText("发送验证码").onClick(async () => {
          if (!this.plugin.settings.phone.trim()) {
            new Notice("请先输入手机号");
            return;
          }
          if (this.countdownRemain > 0) return;
          const ok = await sendCode(this.plugin.settings.phone);
          if (ok) {
            new Notice("验证码已发送");
            this.startCountdown();
          }
        });
      });

    // 3. 验证码输入
    let verificationCode = "";
    new Setting(containerEl)
      .setName("验证码")
      .setDesc("请输入收到的验证码")
      .addText((text) =>
        text
          .setPlaceholder("6 位数字")
          .onChange((val) => {
            verificationCode = val;
          })
      );

    // 4. 登录
    new Setting(containerEl)
      .setName("登录")
      .setDesc(
        this.plugin.settings.token
          ? "已登录，可点击重新登录更换账号"
          : "输入验证码后点击登录"
      )
      .addButton((btn) =>
        btn
          .setButtonText(this.plugin.settings.token ? "已登录" : "登录")
          .onClick(async () => {
            if (!this.plugin.settings.phone.trim()) {
              new Notice("请先输入手机号");
              return;
            }
            if (!verificationCode.trim()) {
              new Notice("请先输入验证码");
              return;
            }
            const result = await doLogin(
              this.plugin.settings.phone,
              verificationCode
            );
            if (result.success) {
              this.plugin.settings.token = result.token;
              await this.plugin.saveSettings();
              new Notice("登录成功");
              this.plugin.startPolling?.();
              this.display(); // 刷新以显示"已登录"
            }
          })
      );

    containerEl.createEl("h3", { text: "同步设置" });

    // 5. 同步间隔
    new Setting(containerEl)
      .setName("同步间隔（秒）")
      .setDesc("自动轮询同步的间隔时间，单位：秒")
      .addText((text) =>
        text
          .setPlaceholder("60")
          .setValue(String(this.plugin.settings.syncIntervalSeconds))
          .onChange(async (val) => {
            const num = parseInt(val, 10);
            if (!isNaN(num) && num > 0) {
              this.plugin.settings.syncIntervalSeconds = num;
              await this.plugin.saveSettings();
              this.plugin.startPolling?.();
            }
          })
      );

    // 6. 补全总结
    new Setting(containerEl)
      .setName("补全总结")
      .setDesc("开启后会调用 batch-abstract 与多总结接口优化内容；若同步失败可关闭，仅使用基础 aiSummary")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.syncEnrichSummaries)
          .onChange(async (val) => {
            this.plugin.settings.syncEnrichSummaries = val;
            await this.plugin.saveSettings();
          })
      );

    // 7. 多总结同步
    new Setting(containerEl)
      .setName("同步多总结")
      .setDesc("同步不同模板/版本的总结内容到笔记（需开启「补全总结」，关闭可减少 API 调用）")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.syncMultipleSummaries)
          .onChange(async (val) => {
            this.plugin.settings.syncMultipleSummaries = val;
            await this.plugin.saveSettings();
          })
      );

    // 7b. 转写段落
    new Setting(containerEl)
      .setName("同步转写段落")
      .setDesc("将分段转写（时间、讲话人、文本）写入每条录音目录下的「转写.md」")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.syncTranscript)
          .onChange(async (val) => {
            this.plugin.settings.syncTranscript = val;
            await this.plugin.saveSettings();
          })
      );

    // 8. 目标文件夹
    new Setting(containerEl)
      .setName("目标文件夹")
      .setDesc("Obsidian 中写入笔记的根目录")
      .addText((text) =>
        text
          .setPlaceholder("Aidee")
          .setValue(this.plugin.settings.targetFolder)
          .onChange(async (val) => {
            this.plugin.settings.targetFolder = (val || "Aidee").trim();
            await this.plugin.saveSettings();
          })
      );

    // 9. 立即同步
    new Setting(containerEl)
      .setName("立即同步")
      .setDesc("点击手动触发一次同步")
      .addButton((btn) =>
        btn.setButtonText("立即同步").onClick(async () => {
          if (!this.plugin.settings.token) {
            new Notice("请先登录");
            return;
          }
          try {
            await this.plugin.syncer.syncAll();
            new Notice("Aidee 同步完成");
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            new Notice(`同步失败: ${msg}`);
          }
        })
      );
  }

  startCountdown(): void {
    this.countdownRemain = 60;
    if (this.countdownTimer) {
      window.clearInterval(this.countdownTimer);
    }
    const tick = () => {
      this.countdownRemain--;
      if (this.sendCodeBtnComponent) {
        this.sendCodeBtnComponent.setButtonText(
          this.countdownRemain > 0 ? `${this.countdownRemain} 秒后重发` : "发送验证码"
        );
        this.sendCodeBtnComponent.setDisabled(this.countdownRemain > 0);
      }
      if (this.countdownRemain <= 0 && this.countdownTimer) {
        window.clearInterval(this.countdownTimer);
        this.countdownTimer = null;
      }
    };
    tick();
    this.countdownTimer = window.setInterval(tick, 1000) as unknown as number;
  }

  hide(): void {
    if (this.countdownTimer) {
      window.clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
  }
}
