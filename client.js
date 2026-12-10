/**
 * Browser half of the dsh-tray-restart bundle.
 *
 * Adds one Settings page under Settings → Tray restart that explains the tray
 * patch, shows the exact commands, and states its limits.
 *
 * The page cannot patch the shell itself: `app.asar` is a file on the Host and
 * the Client cannot write files. It also cannot read the patch state, so it
 * documents the commands rather than showing a switch it could not honour.
 */

window.__ModuleLoader__.load({
  id: 'dsh-tray-restart',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** Section id and nav order, kept beside the registration that uses them. */
    const SECTION_ID = 'tray-restart';
    const SECTION_ORDER = 36;

    /** Locale namespace owned by this bundle. */
    const NS = 'trayRestart';

    /** Dictionaries; English is the fallback every other locale resolves through. */
    const DICTS = {
      en: {
        navLabel: 'Tray restart',
        lede: 'DeepSeek Harness ships a tray menu with Open and Quit. This bundle can add a Restart row between them, so a full relaunch becomes one right-click.',
        notApplied:
          'The tray row is not there yet: it appears after /tray-restart apply and one full restart. Check the current state anytime with /tray-restart status.',
        whyTitle: 'Why this is a shell patch',
        whyBody:
          'The tray icon belongs to the Electron main process. Plugins run in the Host and the browser, and neither can reach the tray or relaunch the app, so the menu row has to be written into the packaged shell. This bundle manages that edit for you.',
        applyTitle: 'Apply it',
        step1: 'Run /tray-restart apply in any session.',
        step2: 'Quit DeepSeek Harness completely.',
        step3: 'Start it again, then right-click the tray icon.',
        applyNote:
          'The patch backs up app.asar first, verifies the rewrite, and restores the backup by itself if verification fails.',
        commandsTitle: 'Commands',
        cmdStatus: 'check whether the patch is applied',
        cmdApply: 'add the tray Restart item',
        cmdRestore: 'put the original app.asar back',
        keepTitle: 'Keep in mind',
        limitPlatformLabel: 'Windows only',
        limitPlatformValue: 'The tray icon is created only on Windows.',
        limitUpdateLabel: 'After updates',
        limitUpdateValue:
          'A DSH update replaces app.asar and removes the patch. Run /tray-restart apply again.',
        limitVersionLabel: 'Version bound',
        limitVersionValue:
          'The patch matches a specific shell layout. On an unsupported build it stops and leaves the archive untouched instead of guessing.',
      },
      zh: {
        navLabel: '托盘重启',
        lede: 'DeepSeek Harness 的托盘菜单只有「打开」和「退出」。本插件可以为它加上一行「重启」，一次右键即可完整重启。',
        notApplied:
          '托盘菜单里现在还没有「重启」：执行 /tray-restart apply 并完整重启一次后才会出现。随时可用 /tray-restart status 查看当前状态。',
        whyTitle: '为什么需要修改外壳',
        whyBody:
          '托盘图标属于 Electron 主进程。插件运行在 Host 和浏览器里，两者都碰不到托盘，也无法重启应用，所以这行菜单只能写进打包后的外壳。本插件替你管理这次修改。',
        applyTitle: '启用步骤',
        step1: '在任意会话里执行 /tray-restart apply。',
        step2: '完全退出 DeepSeek Harness。',
        step3: '重新启动，然后右键托盘图标。',
        applyNote: '补丁会先备份 app.asar，写入后重新校验；校验不通过会自动恢复备份。',
        commandsTitle: '命令',
        cmdStatus: '查看补丁是否已应用',
        cmdApply: '加入托盘「重启」项',
        cmdRestore: '恢复原始 app.asar',
        keepTitle: '注意事项',
        limitPlatformLabel: '仅限 Windows',
        limitPlatformValue: '托盘图标只在 Windows 上创建。',
        limitUpdateLabel: '升级之后',
        limitUpdateValue: 'DSH 升级会替换 app.asar 并移除补丁，需要重新执行 /tray-restart apply。',
        limitVersionLabel: '版本绑定',
        limitVersionValue:
          '补丁匹配特定的外壳结构。遇到不支持的版本会安全中止，保持归档原样，而不是靠猜去改。',
      },
    };

    /** Styles are scoped to this bundle and use host theme tokens only. */
    const CSS = `
.dtr-page { display: flex; flex-direction: column; gap: 16px; padding: 4px 2px 24px; }
.dtr-lede { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.6; }
.dtr-card {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  padding: 14px 16px;
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dtr-card-title { margin: 0; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dtr-row { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; line-height: 1.6; }
.dtr-row-label { min-width: 92px; flex: 0 0 auto; color: var(--dsw-alias-label-secondary); }
.dtr-row-value { color: var(--dsw-alias-label-primary); word-break: break-word; }
.dtr-steps { margin: 0; padding-left: 18px; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.8; }
.dtr-commands { display: flex; flex-direction: column; gap: 8px; }
.dtr-command { display: flex; flex-direction: column; gap: 2px; }
.dtr-command-note { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.6; }
.dtr-state { border-color: var(--dsw-alias-border-l2); }
.dtr-state-text { margin: 0; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.6; }
.dtr-steps { margin: 0; padding-left: 18px; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.8; }
.dtr-note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.7; }
.dtr-inline-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}
`;

    /** One labelled row. */
    function Row({ label, value }) {
      return h(
        'div',
        { className: 'dtr-row' },
        h('span', { className: 'dtr-row-label' }, label),
        h('span', { className: 'dtr-row-value' }, value),
      );
    }

    /** The Settings page. */
    function makePage(t) {
      return function TrayRestartPage() {
        return h(
          'div',
          { className: 'dtr-page' },
          h('p', { className: 'dtr-lede' }, t('lede')),

          h(
            'div',
            { className: 'dtr-card dtr-state' },
            h('p', { className: 'dtr-state-text' }, t('notApplied')),
          ),

          h(
            'div',
            { className: 'dtr-card' },
            h('h2', { className: 'dtr-card-title' }, t('whyTitle')),
            h('p', { className: 'dtr-note' }, t('whyBody')),
          ),

          h(
            'div',
            { className: 'dtr-card' },
            h('h2', { className: 'dtr-card-title' }, t('applyTitle')),
            h(
              'ol',
              { className: 'dtr-steps' },
              h('li', null, t('step1')),
              h('li', null, t('step2')),
              h('li', null, t('step3')),
            ),
            h('p', { className: 'dtr-note' }, t('applyNote')),
          ),

          h(
            'div',
            { className: 'dtr-card' },
            h('h2', { className: 'dtr-card-title' }, t('commandsTitle')),
            h(
              'div',
              { className: 'dtr-commands' },
              h(
                'div',
                { className: 'dtr-command' },
                h('code', { className: 'dtr-inline-code' }, '/tray-restart status'),
                h('span', { className: 'dtr-command-note' }, t('cmdStatus')),
              ),
              h(
                'div',
                { className: 'dtr-command' },
                h('code', { className: 'dtr-inline-code' }, '/tray-restart apply'),
                h('span', { className: 'dtr-command-note' }, t('cmdApply')),
              ),
              h(
                'div',
                { className: 'dtr-command' },
                h('code', { className: 'dtr-inline-code' }, '/tray-restart restore'),
                h('span', { className: 'dtr-command-note' }, t('cmdRestore')),
              ),
            ),
          ),

          h(
            'div',
            { className: 'dtr-card' },
            h('h2', { className: 'dtr-card-title' }, t('keepTitle')),
            h(Row, { label: t('limitPlatformLabel'), value: t('limitPlatformValue') }),
            h(Row, { label: t('limitUpdateLabel'), value: t('limitUpdateValue') }),
            h(Row, { label: t('limitVersionLabel'), value: t('limitVersionValue') }),
          ),
        );
      };
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = ctx.get('slots');
        if (!slots || typeof slots.inject !== 'function') {
          console.warn('[dsh-tray-restart] slots service unavailable; the Settings page was not registered');
          return;
        }

        // Register both dictionaries so the page follows the active locale.
        // The untyped single-locale form keeps this working outside the typed
        // namespace table, which a third-party bundle cannot extend.
        const locale = ctx.get('locale');
        let translate = (key) => DICTS.en[key] ?? key;
        if (locale && typeof locale.register === 'function') {
          for (const [language, dict] of Object.entries(DICTS)) {
            ctx.effect(() => locale.register(NS, language, dict), `dsh-tray-restart: locale ${language}`);
          }
          if (typeof locale.bind === 'function') translate = locale.bind(NS);
        }

        const removeStyle = ctx.effect(() => {
          const style = document.createElement('style');
          style.dataset.dshTrayRestart = '';
          style.textContent = CSS;
          document.head.appendChild(style);
          return () => {
            style.remove();
          };
        }, 'dsh-tray-restart: styles');

        const removeSection = slots.inject('settings.section', () =>
          slots.register(
            {
              name: 'settings.section',
              id: SECTION_ID,
              order: SECTION_ORDER,
              // A thunk is re-read on every projection, so the nav label follows
              // the active locale without re-registering the section.
              label: () => translate('navLabel'),
            },
            makePage(translate),
          ),
        );

        ctx.effect(
          () => () => {
            removeSection();
            removeStyle();
          },
          'dsh-tray-restart: teardown',
        );
      },
    };
  },
});
