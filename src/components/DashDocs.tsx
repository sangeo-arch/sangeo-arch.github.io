/**
 * 사무실 화면 ① 서류·사진 올리기(2026-12-11) — 단추는 「건물 정보·서류」 탭, 올린 자료는 「사진에 항목 붙이기」 탭(올리면 그 탭으로 옮겨 감, 2026-12-31).
 * 올리기 창: 파일 고르기(PDF·JPG·PNG 여러 개) → 파일마다 제목·종류(서류 / 소유자 제공 사진), PDF 는 쓸 쪽만 고르기 → 「올리기」.
 * 올린 뒤에는 새 쪽이 골라진 채로 아래 「항목 붙이기」 줄이 뜬다(항목 붙이는 길은 현장 사진과 하나).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { defaultPages, docFileName, findSameDoc, pickedKind, prepareDoc, titleFromName, uploadDoc, uploadErrorText, type PickedKind, type PreparedDoc } from '../lib/docs';
import { pdfPreview } from '../lib/images';
import { isPriorDoc, priorDocCode } from '../lib/priorDocs';
import { api, fetchFile } from '../lib/sync/api';
import { sha256Hex } from '../lib/sync/files';
import { DOC_METHODS, DOC_PAGES_MAX, DOC_TITLE_MAX, MAX_BYTES, type DocMethod, type ViewDoc, type ViewDocPage } from '../shared/sync-model';
import { pageThumbFile, saveBlob, ukey, type UrlMap } from './dashUtil';
import { trashDoc } from './DashTrash';
import { BottomSheet, runBusy, toast } from './ui';

/** PDF 쪽 미리 보기는 앞 100쪽까지 */
const PREVIEW_MAX = 100;

interface Picked {
  key: string;
  file: File;
  kind: PickedKind;
  title: string;
  method: DocMethod;
  /** PDF 전체 쪽 수와 작은 그림(미리 보기) */
  total: number;
  previews: string[];
  /** 고른 쪽(1부터) */
  chosen: Set<number>;
  same?: ViewDoc;
  /** 한 번 준비한 자료(다시 올릴 때 같은 id·같은 그림으로) */
  prepared?: PreparedDoc;
  /** 준비할 때의 고른 쪽(바뀌면 다시 준비) */
  preparedKey?: string;
  done?: boolean;
}

const methodLabel = (m: DocMethod) => DOC_METHODS.find((x) => x.value === m)?.label ?? '서류';

/** 파일 고르기 창 열기 */
function chooseFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.pdf,application/pdf,.jpg,.jpeg,image/jpeg,.png,image/png';
    input.dataset.testid = 'doc-file-input';
    input.style.display = 'none';
    input.onchange = () => {
      resolve([...(input.files ?? [])]);
      input.remove();
    };
    document.body.appendChild(input);
    input.click();
  });
}

export function DocUploadButton(props: { pid: string; docs: ViewDoc[]; trashDocs: ViewDoc[]; onUploaded(pageIds: string[], firstDocId: string): void }) {
  const [items, setItems] = useState<Picked[] | null>(null);
  const urlsRef = useRef<string[]>([]);
  useEffect(() => () => urlsRef.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const readFiles = async (files: File[]): Promise<Picked[]> => {
    const out: Picked[] = [];
    const bad: string[] = [];
    for (const f of files) {
      const k = pickedKind(f);
      if (!k) {
        bad.push(f.name);
        continue;
      }
      if (k.kind === 'image' && f.size > MAX_BYTES.page) {
        toast(`「${f.name}」 사진이 너무 커요(30MB까지).`, true);
        continue;
      }
      const p: Picked = { key: `${Date.now()}-${Math.random()}`, file: f, kind: k.kind, title: titleFromName(f.name), method: k.kind === 'pdf' ? 'document' : 'owner', total: 1, previews: [], chosen: new Set([1]) };
      const sha = await sha256Hex(f);
      p.same = findSameDoc(sha, k.kind, [...props.docs, ...props.trashDocs]);
      if (k.kind === 'pdf') {
        const r = await pdfPreview(f, PREVIEW_MAX);
        p.total = r.total;
        p.previews = r.pages.map((x) => URL.createObjectURL(x.blob));
        p.chosen = new Set(defaultPages(r.total));
      } else p.previews = [URL.createObjectURL(f)];
      urlsRef.current.push(...p.previews);
      out.push(p);
    }
    if (bad.length) toast(`PDF·JPG·PNG 파일만 올릴 수 있어요. 빠진 파일: ${bad.join(', ')}`, true);
    return out;
  };

  const pick = async (more: boolean) => {
    const files = await chooseFiles();
    if (!files.length) return;
    const got = await runBusy('파일 살펴보는 중', () => readFiles(files));
    if (!got?.length) return;
    setItems((cur) => [...(more && cur ? cur : []), ...got]);
  };

  const patchItem = (key: string, patch: Partial<Picked>) => setItems((cur) => (cur ?? []).map((x) => (x.key === key ? { ...x, ...patch } : x)));

  const upload = async () => {
    const list = (items ?? []).filter((x) => !x.done);
    if (!list.length) return;
    const empty = list.find((x) => x.kind === 'pdf' && x.chosen.size === 0);
    if (empty) return toast(`「${empty.title}」에서 올릴 쪽을 하나 이상 골라 주세요.`, true);
    let failed: unknown = null;
    const pageIds: string[] = [];
    let firstDoc = '';
    await runBusy('올리는 중', async (progress) => {
      for (const [i, it] of list.entries()) {
        const label = `「${it.title || '자료'}」(${i + 1}/${list.length})`;
        try {
          const pagesKey = [...it.chosen].sort((a, b) => a - b).join(',');
          // 고른 쪽이 그대로면 처음 준비한 것(같은 id)으로 이어 올린다
          let prepared = it.prepared && it.preparedKey === pagesKey ? it.prepared : undefined;
          if (!prepared) {
            prepared = await prepareDoc(it.file, { title: it.title, method: it.method, pages: [...it.chosen].sort((a, b) => a - b) }, (d, t) => progress(`${label} 쪽 그림 만드는 중`, d, t));
            it.prepared = prepared;
            it.preparedKey = pagesKey;
          }
          prepared.title = it.title.trim() || '자료';
          prepared.method = it.method;
          await uploadDoc(props.pid, prepared, (d, t) => progress(`${label} 올리는 중`, d, t));
          it.done = true;
          pageIds.push(...prepared.pages.map((p) => p.id));
          firstDoc ||= prepared.id;
        } catch (e) {
          failed = e;
          break;
        }
      }
    });
    if (failed) {
      // 창은 그대로 두고(준비한 그림·id 를 지킴) 「다시 올리기」로 이어서
      setItems((cur) => (cur ? [...cur] : cur));
      toast(uploadErrorText(failed), true);
      return;
    }
    const n = list.length;
    setItems(null);
    urlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    urlsRef.current = [];
    toast(`자료 ${n}개를 올렸어요. 골라진 쪽에 「항목 붙이기」를 눌러 항목을 붙이세요.`);
    props.onUploaded(pageIds, firstDoc);
  };

  const left = (items ?? []).filter((x) => !x.done);
  const retry = left.some((x) => x.prepared);
  return (
    <>
      <button class="btn btn-secondary" type="button" data-testid="doc-upload" onClick={() => pick(false)}>
        서류·사진 올리기
      </button>
      {items && (
        <BottomSheet title="서류·사진 올리기" onClose={() => setItems(null)} closeLabel="그만두기">
          <p class="small" style="margin-top:0">
            검사 합격증·청소 영수증 같은 서류나 소유자에게 받은 사진을 올려요. 올린 자료는 사무실 화면에만 있고 휴대폰 현장 앱으로는 가지 않아요.
            이름·전화번호·계좌번호가 보이는 쪽은 꼭 필요한 것만 올려 주세요.
          </p>
          {left.length === 0 && <p class="empty">올릴 파일이 없어요. 「파일 더 고르기」를 눌러 주세요.</p>}
          {left.map((it) => (
            <div class="dash-doc-new" key={it.key} data-testid="doc-new">
              <label class="field">
                <span>제목</span>
                <input class="input" value={it.title} maxLength={DOC_TITLE_MAX} onInput={(e) => patchItem(it.key, { title: e.currentTarget.value })} />
              </label>
              <div class="dash-seg" role="group" aria-label="자료 종류">
                {DOC_METHODS.map((m) => (
                  <button key={m.value} type="button" aria-pressed={it.method === m.value} onClick={() => patchItem(it.key, { method: m.value })}>
                    {m.label}
                  </button>
                ))}
              </div>
              {it.same && (
                <p class="notice" style="margin:8px 0 0">
                  이미 올린 파일이에요(「{it.same.title}」). 또 올리지 않으려면 아래 「이 파일 빼기」를 누르세요.
                </p>
              )}
              {it.kind === 'pdf' ? (
                <>
                  <p class="small" style="margin:12px 0 4px">
                    <strong class="num">
                      {it.total}쪽 중 {it.chosen.size}쪽
                    </strong>{' '}
                    올려요. 쪽을 누르면 빼거나 다시 넣어요({DOC_PAGES_MAX}쪽까지).
                    {it.total > PREVIEW_MAX ? ` 앞 ${PREVIEW_MAX}쪽만 보여요.` : ''}
                  </p>
                  <div class="link-row">
                    <button class="link" type="button" onClick={() => patchItem(it.key, { chosen: new Set(defaultPages(it.total)) })}>
                      모두 넣기
                    </button>
                    <button class="link" type="button" onClick={() => patchItem(it.key, { chosen: new Set() })}>
                      모두 빼기
                    </button>
                  </div>
                  <div class="thumbs dash-pages">
                    {it.previews.map((src, i) => {
                      const n = i + 1;
                      const on = it.chosen.has(n);
                      return (
                        <button
                          key={n}
                          class="thumb"
                          type="button"
                          aria-pressed={on}
                          aria-label={`${n}쪽 ${on ? '넣음' : '뺌'}`}
                          onClick={() => {
                            const next = new Set(it.chosen);
                            if (on) next.delete(n);
                            else if (next.size >= DOC_PAGES_MAX) return toast(`한 번에 ${DOC_PAGES_MAX}쪽까지 올릴 수 있어요.`, true);
                            else next.add(n);
                            patchItem(it.key, { chosen: next });
                          }}
                        >
                          <img src={src} alt="" />
                          <span class="n num">{n}쪽</span>
                          {on ? <span class="dash-check">넣음</span> : <span class="dash-off">뺌</span>}
                        </button>
                      );
                    })}
                  </div>
                  {it.file.size > MAX_BYTES.doc && <p class="small muted">PDF가 50MB보다 커서 원본 PDF는 빼고 고른 쪽 그림만 올려요.</p>}
                </>
              ) : (
                <div class="dash-pages-one">
                  <img src={it.previews[0]} alt="" />
                </div>
              )}
              <button class="link danger" type="button" onClick={() => setItems((cur) => (cur ?? []).filter((x) => x.key !== it.key))}>
                이 파일 빼기
              </button>
            </div>
          ))}
          <div class="btn-row" style="margin-top:16px">
            <button class="btn btn-secondary" type="button" onClick={() => pick(true)}>
              파일 더 고르기
            </button>
            <button class="btn btn-primary" type="button" disabled={left.length === 0} data-testid="doc-upload-go" onClick={upload}>
              {retry ? '다시 올리기' : '올리기'}
            </button>
          </div>
        </BottomSheet>
      )}
    </>
  );
}

/** 「사진에 항목 붙이기」 아래: 사무실에서 올린 자료(쪽마다 현장 사진처럼 골라 항목을 붙임) */
/** 지난 점검 자료가 휴대폰 어디에 보이는지(안 보이면 왜인지) */
function priorNote(code: string | null, priorCodes: ReadonlySet<string>): string {
  if (!code) return '제목에 항목 번호(예: 3.1.1)가 없어 휴대폰에는 안 보여요. ';
  if (!priorCodes.has(code)) return `「지난번 지적」에 ${code} 항목 줄이 없어 휴대폰에는 아직 안 보여요(그 줄을 더하면 보여요). `;
  return `휴대폰 「지난번 지적」 ${code} 항목에 보여요. `;
}

export function DocsSection(props: {
  pid: string;
  docs: ViewDoc[];
  urls: UrlMap;
  selected: Set<string>;
  onlyUntagged: boolean;
  onToggle(id: string): void;
  onRemoveTag(id: string, tag: string): void;
  onView(doc: ViewDoc, page: ViewDocPage, n: number): void;
  onChanged(): void;
  /** 「지난번 지적」 줄에 붙은 항목 번호(지난 점검 자료가 휴대폰에 보일지 알려 주려고) */
  priorCodes: ReadonlySet<string>;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<ViewDoc | null>(null);
  const shown = props.docs
    .map((d) => ({ d, pages: d.pages.map((p, i) => ({ p, n: i + 1 })).filter(({ p }) => !props.onlyUntagged || p.tags.length === 0) }))
    .filter((x) => x.pages.length > 0);
  if (shown.length === 0) return null;

  const download = async (d: ViewDoc) => {
    const blob = await runBusy('원본 PDF 받는 중', async () => {
      const u = (await api.urls(props.pid, [{ kind: 'doc', id: d.id }])).urls[0]?.url;
      if (!u) throw new Error('원본 PDF가 아직 서버에 없어요.');
      return fetchFile(u);
    });
    if (blob && d.file) saveBlob(blob, docFileName(d.file.name));
  };

  return (
    <section id="dash-docs" data-testid="dash-docs">
      <h2>사무실에서 올린 자료</h2>
      {shown.map(({ d, pages }) => {
        const all = open.has(d.id);
        const list = all ? pages : pages.slice(0, 8);
        return (
          <div class="dash-pin" key={d.id} id={`doc-${d.id}`} data-testid="dash-doc">
            <div class="dash-pin-head">
              <h3>
                {d.title} <span class="cap num">{methodLabel(d.method)} · {d.pages.length}쪽</span>
              </h3>
              {isPriorDoc(d.title) && (
                <p class="small muted" style="margin:0" data-testid="dash-doc-prior">
                  {priorNote(priorDocCode(d.title), props.priorCodes)}
                  지난 점검 자료라 세움터 순서로 받기에는 안 들어가요.
                </p>
              )}
              <div class="link-row">
                {d.file && d.fileUp && (
                  <button class="link" type="button" onClick={() => download(d)}>
                    원본 PDF 받기
                  </button>
                )}
                <button class="link" type="button" onClick={() => setEditing(d)}>
                  고치기
                </button>
                <button
                  class="link danger"
                  type="button"
                  onClick={async () => {
                    if (await trashDoc(props.pid, d)) props.onChanged();
                  }}
                >
                  이 자료 지우기
                </button>
              </div>
            </div>
            <div class="thumbs dash-thumbs">
              {list.map(({ p, n }) => {
                const f = pageThumbFile(p);
                const src = f ? props.urls.get(ukey(f.kind, f.id)) : null;
                const sel = props.selected.has(p.id);
                return (
                  <div class="dash-photo" key={p.id} data-testid="dash-page">
                    <button class="thumb" type="button" aria-pressed={sel} aria-label={`${d.title} ${n}쪽 ${sel ? '고름' : '고르기'}`} onClick={() => props.onToggle(p.id)}>
                      {src ? <img src={src} alt="" loading="lazy" /> : <span class="cap">{p.uploaded ? '불러오는 중…' : '아직 안 올라옴'}</span>}
                      <span class="n num">{n}쪽</span>
                      {sel && <span class="dash-check">고름</span>}
                    </button>
                    {p.tags.length > 0 && (
                      <div class="dash-tags">
                        {p.tags.map((t) => (
                          <button key={t} class="dash-tag" type="button" title="눌러서 이 항목 빼기" onClick={() => props.onRemoveTag(p.id, t)}>
                            {t}
                          </button>
                        ))}
                      </div>
                    )}
                    <div class="link-row">
                      <button class="link" type="button" disabled={!p.uploaded} onClick={() => props.onView(d, p, n)}>
                        크게 보기
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            {pages.length > 8 && (
              <button
                class="link"
                type="button"
                onClick={() =>
                  setOpen((s) => {
                    const next = new Set(s);
                    if (all) next.delete(d.id);
                    else next.add(d.id);
                    return next;
                  })
                }
              >
                {all ? '접기' : `나머지 ${pages.length - 8}쪽 보기`}
              </button>
            )}
          </div>
        );
      })}
      {editing && (
        <DocEditor
          pid={props.pid}
          doc={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            props.onChanged();
          }}
        />
      )}
    </section>
  );
}

function DocEditor(props: { pid: string; doc: ViewDoc; onClose(): void; onSaved(): void }) {
  const [title, setTitle] = useState(props.doc.title);
  const [method, setMethod] = useState<DocMethod>(props.doc.method);
  const save = async () => {
    const ok = await runBusy('저장하는 중', async () => {
      await api.doc(props.pid, { id: props.doc.id, title: title.trim() || '자료', method });
      return true;
    });
    if (!ok) return;
    toast('자료를 고쳤어요.');
    props.onSaved();
  };
  return (
    <BottomSheet title="자료 고치기" onClose={props.onClose} closeLabel="그만두기">
      <label class="field">
        <span>제목</span>
        <input class="input" value={title} maxLength={DOC_TITLE_MAX} onInput={(e) => setTitle(e.currentTarget.value)} />
      </label>
      <div class="dash-seg" role="group" aria-label="자료 종류">
        {DOC_METHODS.map((m) => (
          <button key={m.value} type="button" aria-pressed={method === m.value} onClick={() => setMethod(m.value)}>
            {m.label}
          </button>
        ))}
      </div>
      <p class="small muted">세움터 설명은 「{title.trim() || '자료'}{method === 'owner' ? ' 현황(건축물소유자제공자료)' : ''}」로 만들어져요.</p>
      <div class="btn-row" style="margin-top:16px">
        <button class="btn btn-primary" type="button" onClick={save}>
          저장
        </button>
      </div>
    </BottomSheet>
  );
}
