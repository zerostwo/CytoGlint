import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Files, FolderOpen, Search, X } from 'lucide-react';
import { newSampleLotChanges } from "./sample-lots";
import { useSampleLots } from "./SampleLots";
import { importOrganized, importSelectedFiles, setSampleAnnotations } from './bridge';
import { publishedGroups } from "./compensation-inheritance";
import { useI18n } from './i18n';
import { formatNumber } from './display-number';
import type { Workspace } from './types';
import {
  DEFAULT_SPECIMEN,
  importLocations,
  initialDestination,
  sourceFolders,
  compactSourcePaths,
  matchesSourceFolder,
  fcsSearch,
  inspectFcs,
  inspectDroppedFolder,
  planFcs,
  ordinaryFcsPlan,
  type ImportFcsTarget,
  type FcsSelection,
  type FileIssue,
  type DestinationIssue,
} from './import-fcs';
import './styles/ImportFcs.css';

export type { ImportFcsTarget } from './import-fcs';

type Props = {
  workspace?: Workspace | null;
  target: ImportFcsTarget;
  openProject?: (file:File)=>void;
  imported?: (files:readonly File[])=>void;
  busy: boolean;
  error?: string;
  warn: (message:string)=>void;
  run: (fn: () => Promise<Workspace>) => Promise<boolean>;
  close: () => void;
};

const PAGE_SIZE = 60;
const count = (value?: number) => formatNumber(value, 0);
function bytes(value: number) {
  if (value < 1024) return count(value) + ' B';
  const n = Math.min(3, Math.floor(Math.log(value) / Math.log(1024)));
  return formatNumber(value / 1024 ** n, 1) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][n];
}

const failureMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function ImportFcs({ workspace, target, openProject, imported, busy, error, run, close, warn }: Props) {
  const { locale, diagnostic } = useI18n();
  const zh = locale === 'zh-CN';
  const l = (en: string, cn: string) => (zh ? cn : en);
  const dialog = useRef<HTMLDialogElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const queryInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const scan = useRef<AbortController | null>(null);
  const committing = useRef(false);
  const [hasFolder, setHasFolder] = useState(true);
  const [batch, setBatch] = useState<FcsSelection>({ entries: [], skipped: 0, root: '' });
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState('');
  const [rejected, setRejected] = useState(false);
  const defaultName = l(DEFAULT_SPECIMEN, '已导入样本');
  const [where, setWhere] = useState(() => ({
    ...initialDestination(workspace, target),
    name: defaultName,
  }));
  const [filter, setFilter] = useState<'all' | 'selected' | 'issues'>('all');
  const [search, setSearch] = useState('');
  const [sourceFolder, setSourceFolder] = useState('');
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<number>();
  const [columnCount, setColumnCount] = useState(6);
  const [drag, setDrag] = useState(false);
  const [replacementError, setReplacementError] = useState('');
  const anchor = useRef<number | null>(null);
  const [automatic, setAutomatic] = useState(!!target.ordinary);
  const automaticAvailable = !!target.ordinary && !batch.root;
  const ordinary = automaticAvailable && automatic;
  const openedPicker = useRef(false);
  const [customName, setCustomName] = useState(false);
  const locked = busy || submitting;
  const waiting = locked || !!progress;
  const {selector,lots}=useSampleLots(zh,false,waiting);

  useEffect(() => {
    // A colspan of six creates phantom columns when the compact view
    // hides FCS and size. Keep expanded rows in the visible table grid.
    const compact = window.matchMedia('(max-width: 540px)');
    const resize = () => setColumnCount(compact.matches ? 4 : 6);
    resize();
    compact.addEventListener('change', resize);
    return () => compact.removeEventListener('change', resize);
  }, []);
  useEffect(() => {
    const d = dialog.current!;
    const picker = folder.current!;
    setHasFolder('webkitdirectory' in picker);
    picker.setAttribute('webkitdirectory', '');
    d.showModal();
    // File import and its keyboard shortcut still open the system picker
    // directly. If a browser disallows this, the same dialog remains usable.
    if (target.initialFile) {
      // The file chooser already ran in Local folder. Skip the abandoned
      // StrictMode mount and use the usual inspection and import preview.
      queueMicrotask(() => {
        if (d.open && !openedPicker.current && target.initialFile) {
          openedPicker.current = true;
          void choose([target.initialFile], false);
        }
      });
    } else if (!openedPicker.current && !busy) {
      openedPicker.current = true;
      if (target.folder) {
        if ('webkitdirectory' in picker) picker.click();
      } else files.current?.click();
    }
    return () => {
      scan.current?.abort();
      d.close();
    };
  }, []);
  const dismiss = () => {
    if (locked || committing.current) return;
    scan.current?.abort();
    close();
  };
  const resetError = () => {
    setProblem('');
    setRejected(false);
  };
  const choose = async (items: File[], directory: boolean, dropped?: FileSystemDirectoryEntry) => {
    if ((!items.length && !dropped) || waiting || scan.current || committing.current) return;
    resetError();
    if (openProject && !directory && !dropped && items.some(file=>/\.(json|ffpack)$/i.test(file.name))) {
      if (items.length !== 1) {
        setReplacementError(l('Choose one JSON or .ffpack project or FCS files separately.', '请单独选择一个 JSON 或 .ffpack 项目，或只选择 FCS 文件。'));
        return;
      }
      openProject(items[0]);
      return;
    }
    const token = new AbortController();
    scan.current = token;
    setProgress({ done: 0, total: items.length });
    try {
      const report = (done: number, total: number) => {
        if (!token.signal.aborted) setProgress({ done, total });
      };
      const result = dropped
        ? await inspectDroppedFolder(dropped, token.signal, report)
        : await inspectFcs(items, directory, token.signal, report);
      if (token.signal.aborted) return;
      setReplacementError('');
      anchor.current = null;
      setBatch(result);
      setExpanded(undefined);
      setWhere((current) => ({
        ...current,
        name: customName ? current.name : result.root || defaultName,
      }));
      setSelection(new Set(result.entries.flatMap((row, index) => (row.issue ? [] : [index]))));
      setPage(0);
      setSearch('');
      setSourceFolder('');
      setFilter('all');
    } catch (e) {
      if (!token.signal.aborted) setReplacementError(dropped
        ? l('Cannot read the folder. Try Choose folder.', '无法读取目录，请使用「选择文件夹」。')
        : failureMessage(e));
    } finally {
      if (scan.current === token) {
        scan.current = null;
        setProgress(undefined);
      }
    }
  };
  const read = (element: HTMLInputElement, directory: boolean) => {
    const chosen = Array.from(element.files ?? []);
    element.value = '';
    void choose(chosen, directory);
  };
  const drop = (data: DataTransfer) => {
    setDrag(false);
    if (waiting || committing.current || scan.current) return;
    // The browser only exposes the entry handles during this event.
    const items = Array.from(data.items).filter(item => item.kind === 'file');
    const dirs = items.map(item => item.webkitGetAsEntry?.()).filter(entry => entry?.isDirectory);
    if (dirs.length) {
      if (items.length !== 1) {
        setReplacementError(l('Drop one folder at a time.', '请单独拖入一个文件夹。'));
        return;
      }
      void choose([], true, dirs[0] as FileSystemDirectoryEntry);
    } else if (data.files.length) void choose(Array.from(data.files), false);
    else setReplacementError(l('No readable files. Use Choose files.', '未读取到文件，请使用「选择文件」。'));
  };
  const loc = useMemo(() => importLocations(workspace), [workspace]);
  // A cleared checkbox must not hide a match on its destination. Cache
  // suggested paths separately. Only the selected plan goes to the worker.
  const catalog = useMemo(() => {
    const makePlan = (indices: ReadonlySet<number>) =>
      ordinary
        ? ordinaryFcsPlan(workspace, batch.entries, indices, l('Current experiment', '当前实验'))
        : planFcs(workspace, batch.entries, indices, where);
    const all = new Set(batch.entries.flatMap((row, index) => (row.issue ? [] : [index])));
    return { makePlan, size: all.size, full: makePlan(all) };
  }, [workspace, batch, where, ordinary, zh]);
  const plan = useMemo(
    () => selection.size === catalog.size ? catalog.full : catalog.makePlan(selection),
    [catalog, selection],
  );
  const sourcePaths = useMemo(() => compactSourcePaths(batch.entries), [batch.entries]);
  const folderOptions = useMemo(
    () => batch.root ? sourceFolders(batch.entries, selection) : new Map<string, {total: number; selected: number}>(),
    [batch, selection],
  );
  const owner = useMemo(() => publishedGroups(workspace).forPlacement(plan.input), [workspace, plan]);
  const [independent, skip] = useState(false);
  const optOut = !!owner && independent;
  const groupOptions = useMemo(
    () => loc.nodes.filter((n) => n.kind === 'group').map((n) => ({ id: n.id, path: loc.path(n) })),
    [loc],
  );
  const destinations = loc.nodes.filter(
    (n) => n.kind === 'specimen' && n.parent_id === where.parent && !n.control,
  );
  const nested = batch.entries.some((r) => r.folders.length > 0 && !r.issue);
  const permanent = batch.entries.filter((r) => r.issue).length;
  // The worker reports the filename, not its directory. Never pick a
  // matching row automatically if two selected folders share that filename.
  const failed = useMemo(
    () =>
      rejected && problem
        ? batch.entries.flatMap((row, index) =>
            selection.has(index) && problem.startsWith(row.file.name + ' · ') ? [index] : [],
          )
        : [],
    [batch, selection, rejected, problem],
  );
  const failedIndex = failed.length === 1 ? failed[0] : undefined;
  const warning = (index: number) => {
    const item = plan.preview.get(index);
    return (
      index === failedIndex ||
      !!(batch.entries[index].issue || item?.issue || item?.renamed || item?.duplicate)
    );
  };
  const matching = useMemo(() => {
    const matches = fcsSearch(search);
    return batch.entries.flatMap((entry, index) => {
      if (!matchesSourceFolder(entry, sourceFolder)) return [];
      if (filter === 'selected' && !selection.has(index)) return [];
      if (filter === 'issues' && !warning(index)) return [];
      const preview = plan.preview.get(index) ?? catalog.full.preview.get(index);
      if (!matches(entry, preview?.destination)) return [];
      return [index];
    });
  }, [batch, selection, filter, search, sourceFolder, catalog, plan, failedIndex]);
  const eligible = matching.filter((index) => !batch.entries[index].issue);
  const chosen = eligible.filter((index) => selection.has(index)).length;
  const outside = selection.size - chosen;
  const hiddenDeep = useMemo(() => {
    if (!outside || !plan.overDepth.length) return 0;
    const visible = new Set(matching);
    return plan.overDepth.filter(index => !visible.has(index)).length;
  }, [outside, plan, matching]);
  const totalEvents = useMemo(() => {
    if (!selection.size) return;
    let total = 0;
    for (const index of selection) {
      const events = batch.entries[index]?.events;
      if (events === undefined || !Number.isSafeInteger(total + events)) return;
      total += events;
    }
    return total;
  }, [selection, batch]);
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const visible = matching.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [current, batch, filter, search, sourceFolder]);
  useEffect(() => {
    if (expanded === undefined) return;
    const table = list.current;
    const details = table?.querySelector<HTMLElement>('#fi-details-' + expanded);
    const row = details?.previousElementSibling;
    if (table && details && row) {
      const end = details.getBoundingClientRect().bottom - table.getBoundingClientRect().bottom;
      const room = row.getBoundingClientRect().top - table.getBoundingClientRect().top -
        (table.querySelector('thead')?.clientHeight ?? 0);
      table.scrollTop += Math.max(0, Math.min(end, room));
    }
  }, [expanded]);
  const mark = (indices: number[], on: boolean) => {
    resetError();
    setSelection((previous) => {
      const next = new Set(previous);
      for (const i of indices)
        if (on) next.add(i);
        else next.delete(i);
      return next;
    });
  };
  const selectRow = (index: number, on: boolean, extend: boolean) => {
    const from = anchor.current === null ? -1 : eligible.indexOf(anchor.current);
    const to = eligible.indexOf(index);
    if (extend && from >= 0 && to >= 0) {
      mark(eligible.slice(Math.min(from, to), Math.max(from, to) + 1), on);
    } else {
      anchor.current = index;
      mark([index], on);
    }
  };
  const invalid: Record<FileIssue, string> = {
    depth: l('More than 10 subfolders', '超过 10 层子文件夹'),
    path: l('Invalid relative path', '相对路径无效'),
    version: l('Expected FCS 2.0, 3.0 or 3.1', '需要 FCS 2.0、3.0 或 3.1'),
    header: l('Incomplete FCS header', 'FCS 文件头不完整'),
    offset: l('Invalid FCS TEXT offsets', 'FCS TEXT 偏移无效'),
    read: l('File could not be read', '文件不可读'),
  };
  const issue: Record<DestinationIssue, string> = {
    target: l('Choose an available destination.', '请选择可用的导入位置。'),
    control: l(
      'Choose an ordinary specimen. Control specimens cannot receive imports.',
      '请选择普通标本，不能导入对照标本。',
    ),
    depth: l(
      'Over 10 levels. Choose a higher group or turn off folder grouping.',
      '目标超过 10 层。请选择上级组或取消按目录分组。',
    ),
    name: l('Enter a valid specimen name.', '请输入有效的标本名。'),
  };
  const canImport = !waiting && !replacementError && !plan.issue && !!plan.input.files.length;
  const commit = async () => {
    if (!canImport || committing.current || scan.current) return;
    committing.current = true;
    resetError();
    setSubmitting(true);
    try {
      const success = await run(async () => {
        try {
          const loaded = ordinary
            ? await importSelectedFiles(plan.input.files, optOut)
            : await importOrganized(optOut ? { ...plan.input, skip_inheritance:true } : plan.input);
          if (!lots.length) return loaded;
          // The import has already committed. Add only user-confirmed project
          // annotations in one reversible transaction. On a conflict return the
          // imported workspace with an explicit warning, never import it twice.
          try {
            const changes=newSampleLotChanges(workspace,loaded,plan.input.files.length,lots);
            const updated=await setSampleAnnotations(changes);
            return {...loaded,...updated,compensation_inheritance:loaded.compensation_inheritance};
          } catch {
            warn(l("FCS imported. No lots added. Check existing keywords in Sample information.",
              "FCS 已导入，未添加试剂批号。请核对「样本信息」中的已有关键字。"));
            return loaded;
          }
        } catch (cause) {
          setProblem(failureMessage(cause));
          throw cause;
        }
      });
      if (success) {
        imported?.(plan.input.files);
        close();
      }
      else setRejected(true);
    } catch (cause) {
      setProblem(failureMessage(cause));
      setRejected(true);
    } finally {
      committing.current = false;
      setSubmitting(false);
    }
  };
  const showError = (message: string) => {
    const prefix = plan.input.files.find((f) => message.startsWith(f.name + ' · '))?.name;
    return prefix ? prefix + ' · ' + diagnostic(message.slice(prefix.length + 3)) : diagnostic(message);
  };
  const title = openProject ? l('Open project or import FCS', '打开项目或导入 FCS') : l('Import FCS files', '导入 FCS 文件');
  const chooseFiles = l('Choose files…', '选择文件…'),
    chooseFolder = l('Choose folder…', '选择文件夹…');
  const groupLabel = l('Group', '组'),
    specimenLabel = l('Specimen', '标本');
  const groupName = l('Experiment root', '实验根目录');
  const newSpecimen =
    nested && where.organize
      ? l('Create from folders', '按目录新建标本')
      : l('New specimen', '新建标本');
  const replace = l('Choosing again replaces this preview only.', '重新选择只会替换当前预览。');
  return (
    <dialog
      ref={dialog}
      className="ff-preferences fcs-import"
      aria-label={title}
      aria-busy={waiting}
      data-drag={drag || undefined}
      data-preview={!!batch.entries.length}
      onDragOver={(e) => {
        if (!e.currentTarget.contains(e.target as Node) || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        if (!waiting) setDrag(true);
      }}
      onDragLeave={e => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDrag(false);
      }}
      onDrop={e => {
        if (!e.currentTarget.contains(e.target as Node) || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        drop(e.dataTransfer);
      }}
      onCancel={(event) => {
        // A native file picker also emits cancel when dismissed.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        dismiss();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
        if (!(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
        if (event.key.toLowerCase() === 'f' && !event.altKey && !event.shiftKey && queryInput.current) {
          event.preventDefault();
          event.stopPropagation();
          queryInput.current.focus();
          queryInput.current.select();
          return;
        }
        if (event.key.toLowerCase() === 'o' || event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          if (waiting || event.repeat) return;
          if (event.key === 'Enter') void commit();
          else files.current?.click();
        }
      }}
    >
      <header>
        <strong>{title}</strong>
        <button type="button" disabled={locked} aria-label={l('Close', '关闭')} onClick={dismiss}>
          <X size={15} />
        </button>
      </header>
      <fieldset disabled={waiting}>
        <section className="fi-source">
          <input
            type="file"
            ref={files}
            accept={openProject ? ".fcs,.json,.ffpack" : ".fcs"}
            multiple
            hidden
            aria-label={chooseFiles}
            onChange={(e) => read(e.target, false)}
          />
          <input
            type="file"
            ref={folder}
            multiple
            hidden
            aria-label={chooseFolder}
            onChange={(e) => read(e.target, true)}
          />
          <div className="fi-pickers">
            <button
              className={'fi-action' + (!target.folder || !hasFolder ? ' fi-preferred' : '')}
              type="button"
              title={replace + ' · Ctrl/⌘ + O'}
              aria-keyshortcuts="Control+O Meta+O"
              onClick={() => files.current?.click()}
            >
              <Files size={15} />
              {chooseFiles}
            </button>
            <button
              className={'fi-action' + (target.folder && hasFolder ? ' fi-preferred' : '')}
              type="button"
              title={
                hasFolder
                  ? replace
                  : l('Folder selection is unavailable in this browser', '浏览器不支持选择文件夹')
              }
              disabled={!hasFolder}
              onClick={() => folder.current?.click()}
            >
              <FolderOpen size={15} />
              {chooseFolder}
            </button>
          </div>
          <span className="fi-path" title={batch.root || replace}>
            {batch.root || (batch.entries.length ? l('Local files', '本机文件') : '')}
          </span>
          {selector}
        </section>
        {!batch.entries.length && !progress && (
          <div className="fi-drop">
            <FolderOpen size={20} />
            <strong>{openProject ? l('Drop a JSON or .ffpack project, FCS files or a folder', '拖入 JSON 或 .ffpack 项目、FCS 文件或文件夹') : l('Drop FCS files or a folder', '拖入 FCS 文件或文件夹')}</strong>
            <small>{l('Up to 10 subfolder levels', '最多 10 层子目录')}</small>
          </div>
        )}
        <section className="fi-destination">
          <label className={ordinary ? 'fi-automatic' : undefined}>
            {ordinary ? l('Destination', '导入位置') : groupLabel}
            <select
              aria-label={ordinary ? l('Destination', '导入位置') : groupLabel}
              value={ordinary ? '@automatic' : (where.parent ?? '')}
              onChange={(e) => {
                resetError();
                const auto = e.target.value === '@automatic';
                setAutomatic(auto);
                if (!auto) setWhere({ ...where, parent: e.target.value || null, specimen: null });
              }}
            >
              {automaticAvailable && (
                <option value="@automatic">
                  {l('Default', '默认')} ·{' '}
                  {ordinary && plan.preview.size
                    ? plan.preview.values().next().value?.destination.join(' › ')
                    : l('Current experiment', '当前实验')}
                </option>
              )}
              <option value="">{groupName}</option>
              {where.parent !== null && !groupOptions.some((g) => g.id === where.parent) && (
                <option value={where.parent} disabled>
                  {l('Unavailable group', '组不可用')}
                </option>
              )}
              {groupOptions.map((g) => (
                <option key={g.id} value={g.id} disabled={!g.path}>
                  {g.path?.join(' › ') || g.id}
                </option>
              ))}
            </select>
          </label>
          {!ordinary && (
            <>
              <label>
                {specimenLabel}
                <select
                  aria-label={specimenLabel}
                  value={where.specimen ?? ''}
                  onChange={(e) => {
                    resetError();
                    setWhere({ ...where, specimen: e.target.value || null });
                  }}
                >
                  <option value="">{newSpecimen}</option>
                  {where.specimen !== null && !destinations.some((n) => n.id === where.specimen) && (
                    <option value={where.specimen} disabled>
                      {l('Unavailable specimen', '标本不可用')}
                    </option>
                  )}
                  {destinations.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.name}
                    </option>
                  ))}
                </select>
              </label>
              {where.specimen === null && catalog.full.needsName && (
                <label>
                  {nested && where.organize ? l('Root specimen', '根目录标本') : l('Name', '标本名')}
                  <input
                    type="text"
                    aria-label={l('New specimen name', '新标本名称')}
                    value={where.name}
                    onChange={(e) => {
                      resetError();
                      setCustomName(true);
                      setWhere({ ...where, name: e.target.value });
                    }}
                  />
                </label>
              )}
              {!!where.specimen && (
                <span className="fi-note">
                  {l('Append as new samples in this specimen.', '全部追加为该标本下的新样本。')}
                </span>
              )}
              {nested && !where.specimen && (
                <label className="fi-structure" title={where.organize
                  ? l('The last folder becomes the specimen.', '末级目录作为标本。')
                  : l('All files go into one new specimen.', '全部导入同一个新标本。')}>
                  <input
                    type="checkbox"
                    checked={where.organize}
                    onChange={(e) => {
                      resetError();
                      setWhere({ ...where, organize: e.target.checked });
                    }}
                  />
                  {l('Organize by folder', '按目录分组')}
                  <span>
                    {where.organize
                      ? l('The last folder becomes the specimen.', '末级目录作为标本。')
                      : l('All files go into one new specimen.', '全部导入同一个新标本。')}
                  </span>
                </label>
              )}
            </>
          )}
          {folderOptions.size > 1 && (
            <label className="fi-source-folder">
              <FolderOpen size={14} aria-hidden="true" />
              <select
                aria-label={l('Source folder', '来源目录')}
                title={l('Filter by folder and subfolders', '按来源目录及子目录筛选')}
                value={sourceFolder}
                onChange={(e) => {
                  anchor.current = null;
                  setSourceFolder(e.target.value);
                  setPage(0);
                }}
              >
                <option value="">{l('All folders', '所有目录')}</option>
                {Array.from(folderOptions, ([path, totals]) => (
                  <option key={path} value={path}>
                    {path === '/' ? l('Root files only', '仅根目录文件') : path}
                    {' · '}{count(totals.selected)}/{count(totals.total)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </section>
        {!!batch.entries.length && (
          <>
            <section className="fi-list-tools">
              <label>
                <Search size={14} />
                <input
                  ref={queryInput}
                  aria-keyshortcuts="Control+f Meta+f"
                  type="search"
                  aria-label={l('Find file or destination', '搜索文件或导入位置')}
                  value={search}
                  placeholder={l('File or destination', '文件或导入位置')}
                  onChange={(e) => {
                    anchor.current = null;
                    setSearch(e.target.value);
                    setPage(0);
                  }}
                />
              </label>
              <select
                aria-label={l('Show files', '显示文件')}
                value={filter}
                onChange={(e) => {
                  anchor.current = null;
                  setFilter(e.target.value as typeof filter);
                  setPage(0);
                }}
              >
                <option value="all">{l('All files', '全部文件')}</option>
                <option value="selected">{l('Selected', '已勾选')}</option>
                <option value="issues">{l('Needs review', '需核对')}</option>
              </select>
              <span>
                {count(matching.length)} {l(matching.length === 1 ? 'file' : 'files', '个文件')}
              </span>
              {outside > 0 && (
                <span className="fi-outside">
                  {l('Selected outside filter', '筛选外已选')} {count(outside)}
                  {!!eligible.length && (
                    <button type="button" className="fi-action fi-only"
                      title={l('Select all available matches on every page and clear other files', '只勾选所有页中符合筛选条件的可用文件')}
                      onClick={() => {
                        resetError();
                        anchor.current = null;
                        setSelection(new Set(eligible));
                        queryInput.current?.focus();
                      }}>
                      {l('Only matches', '仅选筛选结果')} ({count(eligible.length)})
                    </button>
                  )}
                </span>
              )}
              {pages > 1 && (
                <div>
                  <button
                    className="fi-action"
                    type="button"
                    disabled={!current}
                    aria-label={l('Previous page', '上一页')}
                    onClick={() => setPage(current - 1)}
                  >
                    <ChevronLeft size={13} />
                  </button>
                  <span>
                    {current + 1} / {pages}
                  </span>
                  <button
                    className="fi-action"
                    type="button"
                    disabled={current + 1 === pages}
                    aria-label={l('Next page', '下一页')}
                    onClick={() => setPage(current + 1)}
                  >
                    <ChevronRight size={13} />
                  </button>
                </div>
              )}
            </section>
            <section className="fi-table" ref={list}>
              <table>
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        aria-label={l('Select all filtered files', '全选筛选结果')}
                        checked={!!chosen && chosen === eligible.length}
                        disabled={!eligible.length}
                        ref={(e) => {
                          if (e) e.indeterminate = chosen > 0 && chosen < eligible.length;
                        }}
                        onChange={(e) => { anchor.current = null; mark(eligible, e.target.checked); }}
                      />
                    </th>
                    <th>{l('File', '文件')}</th>
                    <th>FCS</th>
                    <th>{l('Events', '事件数')}</th>
                    <th>{l('Size', '大小')}</th>
                    <th>{l('Destination', '导入位置')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((index) => {
                    const row = batch.entries[index],
                      item = plan.preview.get(index);
                    const message = row.issue
                      ? invalid[row.issue]
                      : item?.issue
                        ? issue[item.issue]
                        : '';
                    const folders = (item ?? catalog.full.preview.get(index))?.destination;
                    const destination = folders?.join(' › ');
                    const showPath = row.folders.length > 0 || (folders?.length ?? 0) > 1 ||
                      row.file.name.length > 14 || (destination?.length ?? 0) > 11;
                    const isOpen = showPath && expanded === index;
                    const details = 'fi-details-' + index;
                    const toggle = isOpen ? l('Hide path', '收起路径') : l('Full path', '完整路径');
                    const { prefix, full } = sourcePaths[index];
                    const hint = !item && destination
                      ? l('With all files selected · ', '全选时预计位置 · ') + destination
                      : destination;
                    return (
                      <Fragment key={index}>
                        <tr
                          data-file-index={index}
                          data-invalid={!!message}
                          data-selected={selection.has(index)}
                          data-disabled={!!row.issue || waiting}
                          onMouseDown={(e) => {
                            if (e.shiftKey && !row.issue && !(e.target as Element).closest('input')) e.preventDefault();
                          }}
                          onClick={(e) => {
                            if (waiting || row.issue || (e.target as Element).closest('input, label, button')) return;
                            const text = window.getSelection();
                            if (!e.shiftKey && text && !text.isCollapsed && e.currentTarget.contains(text.anchorNode)) return;
                            selectRow(index, !selection.has(index), e.shiftKey);
                          }}
                        >
                          <td>
                            <input
                              type="checkbox"
                              id={'fi-source-' + index}
                              aria-label={row.path}
                              checked={selection.has(index)}
                              disabled={!!row.issue}
                              onChange={(e) => selectRow(index, e.target.checked, (e.nativeEvent as MouseEvent).shiftKey)}
                            />
                          </td>
                          <td title={row.path}>
                            <div className="fi-name" data-full={full || undefined}>
                              {showPath && (
                                <button type="button" className="fi-toggle-path"
                                  title={toggle}
                                  aria-label={toggle + ' · ' + row.path}
                                  aria-expanded={isOpen}
                                  aria-controls={isOpen ? details : undefined}
                                  onClick={() => setExpanded(isOpen ? undefined : index)}>
                                  {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                </button>
                              )}
                              <label htmlFor={'fi-source-' + index}
                                onClick={e => {
                                  if (!e.shiftKey || waiting || row.issue) return;
                                  e.preventDefault();
                                  selectRow(index, !selection.has(index), true);
                                }}
                                title={row.path + l(' · Shift-click for a range', ' · Shift 单击连续选择')}>
                                {prefix && <span className="fi-prefix">{prefix}</span>}
                                <span className="fi-filename">{row.file.name}</span>
                              </label>
                            </div>
                            {index === failedIndex && (
                              <span className="fi-alert"> · {l('Failed', '失败')}</span>
                            )}
                          </td>
                          <td>{row.version || '—'}</td>
                          <td>
                            {count(row.events)}
                            <small className="fi-compact-file">{row.version ? row.version + ' · ' : ''}{bytes(row.file.size)}</small>
                          </td>
                          <td>{bytes(row.file.size)}</td>
                          <td title={message || hint}>
                            {message ? (
                              <span className="fi-alert">
                                {row.issue === 'depth'
                                  ? l('Depth ', '层级 ') + count(row.folders.length) + '/10'
                                  : item?.issue === 'depth' ? l('Too deep', '层级超限') : message}
                              </span>
                            ) : (
                              <>
                                <span className={item?.renamed ? 'fi-rename' : ''}>
                                  {folders && folders.length > 2
                                    ? '… › ' + folders.at(-1)
                                    : destination || '—'}
                                </span>
                                {item?.duplicate && (
                                  <span className="fi-alert"> · {l('Repeated name', '样本重名')}</span>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="fi-details" id={details}>
                            <td colSpan={columnCount}>
                              <div><b>{l('Source', '来源')}</b><span>{row.path}</span></div>
                              {hint && <div><b>{l('Destination', '导入位置')}</b><span>{hint}</span></div>}
                              {message && <span className="fi-alert">{message}</span>}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                  {!visible.length && (
                    <tr>
                      <td colSpan={columnCount}>{l('No matching files', '没有符合条件的文件')}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </section>
          </>
        )}
      </fieldset>
      {progress ? (
        <section className="fi-progress" role="status">
          <span>
            {progress.total
              ? l('Checking headers', '检查文件头') + ' · ' + count(progress.done) + '/' + count(progress.total)
              : l('Reading folder', '读取目录') + ' · ' + count(progress.done)}
          </span>
          <progress max={progress.total || 1} value={progress.total ? progress.done : undefined} />
          <button className="fi-action" type="button" onClick={() => scan.current?.abort()}>
            {l('Stop', '停止')}
          </button>
        </section>
      ) : (
        <>
          {(batch.entries.length > 0 || batch.skipped > 0) && (
            <section className="fi-report" role="status">
              <span>
                {l('Selected', '已勾选')} {count(plan.input.files.length)} /{' '}
                {count(batch.entries.length)} · {bytes(plan.bytes)}
              </span>
              {totalEvents !== undefined && <span>{l('Declared events', '文件头事件数')} {count(totalEvents)}</span>}
              {plan.groups > 0 && <span>{l('New groups', '新建组')} {count(plan.groups)}</span>}
              {plan.specimens > 0 && <span>{l('New specimens', '新建标本')} {count(plan.specimens)}</span>}
              {!!batch.skipped && (
                <span>
                  {l('Non-FCS skipped', '跳过非 FCS')} {count(batch.skipped)}
                </span>
              )}
              {!!permanent && (
                <span className="fi-alert">
                  {l('Unavailable', '不可导入')} {count(permanent)}
                </span>
              )}
            </section>
          )}
          {(!!plan.renamed || !!plan.duplicates) && (
            <p className="fi-alert">
              {l(
                'Names were shortened or repeated. Review the destinations. Existing samples will be kept.',
                '名称已缩短或存在重名，请核对导入位置。已有样本将保留。',
              )}
            </p>
          )}
          {!batch.entries.length && batch.skipped > 0 && (
            <p className="fi-alert">{l('No FCS files found.', '未找到 FCS 文件。')}</p>
          )}
          {plan.issue && (
            <p className="fi-error" role="alert">
              {issue[plan.issue]}
              {plan.issue === 'depth' && plan.overDepth.length > 0 && (
                <button type="button" className="fi-action fi-skip-deep" disabled={waiting}
                  title={l('Deselect only files that cannot fit here, across all pages and filters',
                    '取消勾选无法放入此位置的文件，包括其他页和筛选外的文件')}
                  onClick={() => {
                    anchor.current = null;
                    mark(plan.overDepth, false);
                    queryInput.current?.focus();
                  }}>
                  {l('Deselect too deep', '取消勾选超限项')} ({count(plan.overDepth.length)})
                  {!!hiddenDeep && ' · ' + l('Outside filter ', '筛选外 ') + count(hiddenDeep)}
                </button>
              )}
            </p>
          )}
          {replacementError && (
            <p className="fi-error" role="alert">
              {replacementError}
              {!!batch.entries.length && (
                <button type="button" className="fi-action fi-resume" onClick={() => { setReplacementError(''); queryInput.current?.focus(); }}>
                  {l('Resume previous preview', '恢复上次预览')}
                </button>
              )}
            </p>
          )}
          {(problem || rejected) && (
            <p className="fi-error" role="alert">
              {rejected && l('Import failed. No files were added. ', '导入失败，未添加任何文件。')}
              {showError(problem || error || '')}
              {failedIndex !== undefined && (
                <button
                  type="button"
                  className="fi-action"
                  disabled={waiting}
                  onClick={() => mark([failedIndex], false)}
                >
                  {l('Deselect failed file', '取消勾选失败文件')}
                </button>
              )}
            </p>
          )}
        </>
      )}
      <footer>
        <small id="fi-precision">
          {l("FCS analysis uses 32-bit floats. Large integers and doubles may round or underflow on import. Raw cannot recover lost precision. Keep the original file.",
            "FCS 分析使用 32 位浮点数。导入大整数或双精度数时可能舍入或下溢，Raw（原始通道）无法恢复丢失的精度。请保留原文件。")}
        </small>
        {owner && !submitting ? (
          <label className="fi-inherit" title={owner.name}>
            <input type="checkbox" data-import-inherit="" checked={!independent}
              disabled={waiting} onChange={e=>skip(!e.target.checked)} />
            {l("Link compatible samples", "兼容样本自动链接")} · <b>{owner.name}</b>
          </label>
        ) : <span>
          {submitting
            ? l('Checking and importing the batch…', '正在校验并导入整批文件…')
            : l('Header preview · Full validation on import', '文件头预览 · 导入时完整校验')}
        </span>}
        <button type="button" className="secondary" disabled={locked} onClick={dismiss}>
          {l('Cancel', '取消')}
        </button>
        <button
          type="button"
          disabled={!canImport}
          aria-describedby="fi-precision"
          aria-keyshortcuts="Control+Enter Meta+Enter"
          title="Ctrl/⌘ + Enter"
          onClick={() => void commit()}
        >
          {l('Import', '导入')}
          {!!plan.input.files.length && ' (' + count(plan.input.files.length) + ')'}
        </button>
      </footer>
    </dialog>
  );
}
export default ImportFcs;
