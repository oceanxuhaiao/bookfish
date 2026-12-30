/**
 * WebUI: update an existing book by appending newly published chapters.
 *
 * The panel is a thin, explicit user-driven front-end over the library's
 * deterministic matcher and append ledger: choose a local book file (TXT,
 * Markdown, EPUB or PDF), see a preview (original last chapter, first/last new chapter,
 * count, warnings), optionally correct the seam start, confirm or cancel, and
 * later undo an unread append. Everything is local: nothing here calls a model.
 *
 * Visibility belongs to the caller: the book detail's "更新这本书 / Update this
 * book" button expands/collapses this panel in place. The panel starts
 * collapsed and renders no controls while collapsed; expanding reads the
 * server state once (a read-only call), and toggling never writes.
 */
import type { WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import type { AppendPreview, RiskCode } from '../book-update-types.ts';
import type { AppliedUpdateRecord } from '../book-update-storage.ts';
import { describeImportError } from '../import-errors.ts';

type Say = (zh: string, english: string) => string;

export interface BookUpdateOptions {
  /** Called with the new expanded/collapsed state when the caller toggles. */
  onToggle?: (expanded: boolean) => void;
}

export interface BookUpdateHandle {
  root: HTMLElement;
  /** Re-read the book's update state from the server (while expanded). */
  refresh(): Promise<void>;
  /** Update the display title shown in the panel heading. */
  setTitle(title: string): void;
  /** Expand/collapse the panel body. Expanding reads state; toggling never writes. */
  setExpanded(expanded: boolean): void;
  /** Whether the panel body is currently expanded. */
  isExpanded(): boolean;
  dispose(): void;
}

interface UpdateState {
  pending: { id: string; bookKey: string; expiresAt: number; generation: number; planHash: string; preview: AppendPreview } | null;
  applied: AppliedUpdateRecord[];
  continuity: {
    bookKey: string; frontier: number; totalSegments: number; complete: boolean;
    unreadAppendedChapters: number; unreadAppendedSegments: number;
    readToEndBeforeAppend: boolean; continueAtNewContent: boolean;
  } | null;
}

interface PreviewResult {
  previewId: string; expiresAt: number; generation: number; planHash: string; preview: AppendPreview;
}

const DECISION_LABEL: Record<string, [string, string]> = {
  append: ['可以追加', 'Ready to append'],
  confirm: ['需要你确认', 'Needs your confirmation'],
  blocked: ['无法追加', 'Cannot append'],
  nothing_new: ['没有新章节', 'No new chapters'],
};

const ISSUE_LABEL: Record<RiskCode, [string, string]> = {
  gap_suspected: ['可能缺章', 'Possible missing chapters'],
  out_of_order: ['章节乱序', 'Chapters out of order'],
  duplicate_chapter: ['重复章节', 'Duplicate chapter'],
  seam_conflict: ['衔接处同名章节正文不同', 'Seam chapter text differs'],
  volume_restart: ['新卷重新编号', 'New volume restarted numbering'],
  unnumbered_or_extra: ['番外/无编号章节', 'Extra or unnumbered chapter'],
  number_regression: ['章节编号倒退', 'Chapter number went backwards'],
  title_mismatch: ['同编号不同标题', 'Same number, different title'],
  suspicious_match: ['可能是另一本书', 'Possibly another book'],
  empty_chapter: ['空章节', 'Empty chapter'],
  perhaps_overlap: ['可能与原书重合', 'May overlap the existing book'],
  title_change: ['书名或作者不一致', 'Title or author differs'],
};

export function mountBookUpdate(
  ctx: WebUiPanelContext, say: Say, bookKey: string,
  hooks: { onChange?: () => void | Promise<void>; onBookChanged?: () => void | Promise<void> } & BookUpdateOptions = {},
): BookUpdateHandle {
  let disposed = false;
  let expanded = false;
  let state: UpdateState = { pending: null, applied: [], continuity: null };
  let busy = false;
  let error: string | null = null;
  let notice: string | null = null;
  let manualIndex: number | null = null;
  let lastText: string | null = null;
  let lastName: string | undefined;

  const root = document.createElement('section');
  root.className = 'bf-update';
  root.dataset.bookKey = bookKey;
  root.hidden = true;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', parent: HTMLElement = root) => {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  };

  const invoke = async <T,>(method: string, args: unknown[]): Promise<T> => {
    try {
      return await ctx.invoke<T>(method, args) as T;
    } catch (e) {
      const message = String(e).replace(/^(?:(?:WebUiInvokeError|Error):\s*)+/u, '').trim();
      throw new Error(message || say('操作失败', 'Operation failed'));
    }
  };

  const run = async (action: () => Promise<void>) => {
    if (busy || disposed) return;
    busy = true;
    error = null;
    render();
    try {
      await action();
    } catch (e) {
      if (!disposed) error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
      if (!disposed) render();
    }
  };

  const refresh = async () => {
    if (disposed) return;
    const next = await invoke<UpdateState>('book_update_state', [bookKey]);
    if (disposed) return;
    state = {
      pending: next.pending ?? null,
      applied: Array.isArray(next.applied) ? next.applied : [],
      continuity: next.continuity ?? null,
    };
    render();
  };

  const doPreview = async (text: string, filename?: string) => {
    lastText = text;
    lastName = filename;
    const options: Record<string, unknown> = {};
    if (manualIndex !== null) options.manualStart = { chapterIndex: manualIndex };
    const result = await invoke<PreviewResult>('book_update_preview', [{
      bookKey, text, ...(filename ? { filename } : {}), options,
    }]);
    if (disposed) return;
    // Preview was stored in the library; re-read the combined state.
    await refresh();
    // The preview result is authoritative for this run; state.pending should match.
    void result;
    notice = null;
  };

  const doConfirm = async () => {
    const pending = state.pending;
    if (!pending) return;
    const preview = pending.preview;
    if (preview.decision === 'blocked') throw new Error(say('预览被阻止，无法追加。', 'This preview is blocked and cannot be appended.'));
    if (preview.decision === 'nothing_new') throw new Error(say('没有可追加的新章节。', 'There are no new chapters to append.'));
    if (preview.decision === 'confirm') {
      const ok = await ctx.ui.confirm({
        title: say('确认追加到《' + bookTitle() + '》？', 'Append to “' + bookTitle() + '”?'),
        body: say('将追加 ' + preview.newChapterCount + ' 章到原书末尾；不会改写已有章节，也不会把新增正文记为已读。',
          'This appends ' + preview.newChapterCount + ' chapter(s) to the end. Existing chapters are unchanged and new text is not marked as read.'),
      });
      if (!ok || disposed) return;
    }
    await invoke('book_update_confirm', [{ bookKey, previewId: pending.id, planHash: pending.planHash, confirmed: true }]);
    if (disposed) return;
    notice = say('已追加新章节。', 'New chapters were appended.');
    await refresh();
    await hooks.onChange?.();
  };

  const doCancel = async () => {
    await invoke('book_update_cancel', [bookKey]);
    if (disposed) return;
    notice = say('已取消预览。', 'Preview cancelled.');
    await refresh();
  };

  const doUndo = async (updateId: string) => {
    const ok = await ctx.ui.confirm({
      title: say('撤销这次追加？', 'Undo this append?'),
      body: say('只会撤销尚未阅读的追加内容，恢复原书；撤销后原书与阅读进度回到追加前。',
        'This undoes an unread append only and restores the book; progress returns to before the append.'),
      danger: false,
    });
    if (!ok || disposed) return;
    await invoke('book_update_undo', [{ bookKey, updateId }]);
    if (disposed) return;
    notice = say('已撤销追加。', 'Append undone.');
    await refresh();
    await hooks.onChange?.();
  };

  let bookTitleCache = '';
  const bookTitle = () => bookTitleCache || say('这本书', 'this book');

  /** Upload one EPUB/PDF through the same bounded staging path as local import. */
  const doUploadedPreview = async (file: File): Promise<void> => {
    const task = await invoke<{ id: string; chunkBytes: number }>('upload_begin', [{
      kind: 'update', bookKey, filename: file.name, size: file.size,
    }]);
    try {
      for (let offset = 0; offset < file.size; offset += task.chunkBytes) {
        if (disposed || ctx.signal.aborted) throw new Error(say('已取消。', 'Cancelled.'));
        const bytes = new Uint8Array(await file.slice(offset, offset + task.chunkBytes).arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const ack = await invoke<{ offset: number }>('upload_chunk', [task.id, offset, btoa(binary)]);
        if (ack.offset !== offset + bytes.length) throw new Error(say('上传校验失败，请重试。', 'Upload acknowledgement mismatch; try again.'));
      }
      const started = await invoke<{ state: string; result?: PreviewResult; error?: string }>('book_update_finish', [task.id]);
      if (started.state !== 'done' || !started.result) throw new Error(started.error ?? say('更新文件处理失败。', 'Could not process the update file.'));
      lastText = null;
      lastName = file.name;
      manualIndex = null;
      await refresh();
      notice = null;
    } catch (e) {
      if (!disposed) await invoke('transfer_cancel', [task.id]).catch(() => undefined);
      throw e;
    }
  };

  const chooseFile = async (file: File) => {
    if (disposed) return;
    busy = true; error = null; notice = null; render();
    try {
      if (file.size > 100 * 1024 * 1024) throw new Error(say('文件超过 100 MiB。', 'The file is larger than 100 MiB.'));
      if (!/\.(txt|md|epub|pdf)$/iu.test(file.name)) throw new Error(say('支持 TXT / Markdown / EPUB / PDF 更新文件。', 'The panel accepts TXT, Markdown, EPUB and PDF update files.'));
      manualIndex = null;
      if (/\.(epub|pdf)$/iu.test(file.name)) {
        await doUploadedPreview(file);
      } else {
        const text = await file.text();
        await doPreview(text, file.name);
      }
    } catch (e) {
      if (!disposed) error = describeImportError(e instanceof Error ? e.message : String(e), say);
    } finally {
      busy = false;
      if (!disposed) render();
    }
  };

  const rePreviewWithManualStart = async (index: number | null) => {
    const text = lastText;
    if (text === null) {
      if (!state.pending) { manualIndex = index; render(); return; }
      await run(async () => {
        manualIndex = index;
        const options = manualIndex === null ? {} : { manualStart: { chapterIndex: manualIndex } };
        await invoke<PreviewResult>('book_update_repreview', [{ bookKey, previewId: state.pending!.id, options }]);
        await refresh();
        notice = null;
      });
      return;
    }
    await run(async () => {
      manualIndex = index;
      await doPreview(text, lastName);
    });
  };

  const render = () => {
    if (disposed) return;
    root.hidden = !expanded;
    root.replaceChildren();
    if (!expanded) return;
    const header = el('div', '', root);
    header.className = 'detail-actions bf-update-head';
    el('h3', say('追加新章节', 'Append new chapters'), header);
    el('p', say('更新《' + bookTitle() + '》：本地识别新增章节并追加到原书末尾；不联网、不调用模型、不改写已有正文，也不会把新增内容记为已读。',
      'Update “' + bookTitle() + '”: new chapters are detected locally and appended to the end; no network, no model calls, existing text is unchanged, and new text is not marked read.'), root);

    const fileLabel = el('label', '', root);
    fileLabel.className = 'bf-update-file-label';
    fileLabel.textContent = say('选择更新文件（TXT / Markdown / EPUB / PDF）：', 'Choose update file (TXT / Markdown / EPUB / PDF): ');
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.txt,.md,.epub,.pdf,text/plain,text/markdown,application/epub+zip,application/pdf';
    fileInput.className = 'bf-update-file';
    fileInput.disabled = busy;
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) void chooseFile(file);
    }, { signal: ctx.signal });
    fileLabel.append(fileInput);

    if (busy) el('p', say('正在读取更新文件…', 'Reading the update file…'), root).className = 'bf-update-busy';
    if (error) { const p = el('p', say('错误：', 'Error: ') + error, root); p.className = 'selection-error bf-update-error'; p.setAttribute('role', 'alert'); }
    if (notice) { const p = el('p', notice, root); p.className = 'messages bf-update-notice'; p.setAttribute('role', 'status'); }

    const pending = state.pending;
    if (pending) {
      const preview = pending.preview;
      const card = el('section', '', root);
      card.className = 'card bf-update-preview';
      const dec = DECISION_LABEL[preview.decision] ?? [preview.decision, preview.decision];
      el('p', say('结果：', 'Decision: ') + say(dec[0], dec[1]), card);
      el('p', say('原书末章：', 'Existing last chapter: ') + (preview.existingLastChapter ? preview.existingLastChapter.title : say('（未识别）', '(unknown)')), card);
      el('p', say('新增首章：', 'First new chapter: ') + (preview.firstNewChapter ? preview.firstNewChapter.title : say('（无）', '(none)')), card);
      el('p', say('新增末章：', 'Last new chapter: ') + (preview.lastNewChapter ? preview.lastNewChapter.title : say('（无）', '(none)')), card);
      el('p', say('新增数量：', 'New chapter count: ') + preview.newChapterCount + say(' 章，共 ', ' chapters, ') + preview.addedChars + say(' 字', ' chars'), card);
      for (const issue of preview.issues) {
        const lab = ISSUE_LABEL[issue.code] ?? [issue.code, issue.code];
        const row = el('p', '· ' + say(lab[0], lab[1]) + (issue.title ? '：' + issue.title : '') + ' — ' + issue.message, card);
        row.className = issue.severity === 'blocking' ? 'selection-error' : 'bf-update-issue';
      }
      // Manual start correction (when there are detected new chapters).
      if (preview.newChapters.length > 0) {
        const correct = el('div', '', card);
        correct.className = 'detail-actions';
        const label = el('label', '', correct);
        label.textContent = say('纠正：从第几个新增章节开始追加 ', 'Correct: start from new chapter ');
        const select = document.createElement('select');
        select.className = 'bf-update-start';
        const none = document.createElement('option');
        none.value = '';
        none.textContent = say('自动判断', 'Automatic');
        select.append(none);
        preview.newChapters.forEach((c, i) => {
          const option = document.createElement('option');
          // ManualStartSpec.chapterIndex addresses the chapter's 0-based order
          // among chapters detected in the new text (c.order), which can differ
          // from its position in this filtered new-chapters list (e.g. when a
          // leading chapter was skipped by a manual correction).
          option.value = String(c.order);
          option.textContent = (i + 1) + '. ' + c.title;
          select.append(option);
        });
        select.value = manualIndex === null ? '' : String(manualIndex);
        select.disabled = busy;
        select.addEventListener('change', () => { void rePreviewWithManualStart(select.value === '' ? null : Number(select.value)); }, { signal: ctx.signal });
        label.append(select);
      }
      const actions = el('div', '', card);
      actions.className = 'detail-actions';
      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'primary bf-update-confirm';
      confirmBtn.textContent = say('确认追加', 'Confirm append');
      confirmBtn.disabled = busy || preview.decision === 'blocked' || preview.decision === 'nothing_new';
      confirmBtn.addEventListener('click', () => { void run(doConfirm); }, { signal: ctx.signal });
      actions.append(confirmBtn);
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'bf-update-cancel';
      cancelBtn.textContent = say('取消预览', 'Cancel preview');
      cancelBtn.disabled = busy;
      cancelBtn.addEventListener('click', () => { void run(doCancel); }, { signal: ctx.signal });
      actions.append(cancelBtn);
    }

    // Applied updates (with undo while unread).
    const active = state.applied.filter((r) => r.undoneAt === undefined);
    if (active.length > 0) {
      const list = el('section', '', root);
      list.className = 'bf-update-list';
      el('h4', say('已追加的更新', 'Applied updates'), list);
      let newestFirst = true;
      for (const row of active) {
        const item = el('div', '', list);
        item.className = 'bf-update-item';
        el('p', say('追加 ', 'Appended ') + row.addedChapterCount + say(' 章（', ' chapters (') + row.addedChapterTitles.join('、') + '）', item);
        if (row.undoable) {
          const undo = document.createElement('button');
          undo.type = 'button';
          undo.className = 'bf-update-undo danger';
          undo.textContent = say('撤销这次追加', 'Undo this append');
          undo.disabled = busy || !newestFirst;
          undo.addEventListener('click', () => { void run(() => doUndo(row.id)); }, { signal: ctx.signal });
          item.append(undo);
        } else {
          el('small', say('这部分新增正文已经读过，不能再撤销。', 'This appended text has been read and can no longer be undone.'), item);
        }
        newestFirst = false;
      }
    }
  };

  const setExpanded = (next: boolean) => {
    if (disposed) return;
    const changed = expanded !== next;
    expanded = next;
    if (changed && !next) {
      // Collapsing clears transient UI errors/notices; library state (pending
      // preview, applied updates) is kept so expanding again shows it.
      error = null;
      notice = null;
    }
    render();
    if (changed) hooks.onToggle?.(expanded);
    if (expanded) void refresh();
  };

  // Resolve the display title from the detail payload when available: the
  // caller may set `setTitle`.
  const setTitle = (title: string) => { bookTitleCache = title; render(); };

  render();
  return {
    root,
    refresh: async () => { if (expanded) await refresh(); },
    setTitle,
    setExpanded,
    isExpanded: () => expanded,
    dispose() { disposed = true; root.remove(); },
  };
}
