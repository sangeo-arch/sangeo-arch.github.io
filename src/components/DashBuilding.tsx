/**
 * 사무실 화면: 건물 정보(건축물대장). 정부24 등에서 받은 건축물대장 PDF를 올리면 칸을 자동으로 채우고,
 * 사람이 확인한 뒤 「저장」한다. 스캔·사진 파일은 글자를 못 읽어 칸을 직접 적는다. 파일은 서버에 같이 둔다.
 */
import { useState } from 'preact/hooks';
import { keepNumber } from '../lib/classify';
import { newId } from '../lib/db';
import { readLedgerPdf } from '../lib/ledger';
import { api, fetchFile, putFile } from '../lib/sync/api';
import { sha256Hex } from '../lib/sync/files';
import { BUILDING_FIELDS, LEDGER_MIMES, MAX_BYTES, cleanBuilding, type BuildingInfo, type ProjectView } from '../shared/sync-model';
import { BottomSheet, runBusy, toast } from './ui';

function ledgerMime(f: File): string {
  const t = (f.type || '').toLowerCase();
  if (LEDGER_MIMES.has(t)) return t;
  if (/\.pdf$/i.test(f.name)) return 'application/pdf';
  if (/\.jpe?g$/i.test(f.name)) return 'image/jpeg';
  if (/\.png$/i.test(f.name)) return 'image/png';
  return t;
}

/** 받은 파일을 내려받기 폴더로 */
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function BuildingPanel(props: { pid: string; view: ProjectView; onChanged(): void }) {
  const { pid, view } = props;
  const building = view.project?.building ?? {};
  const ledger = view.project?.ledger;
  const filled = BUILDING_FIELDS.filter((f) => building[f.key]);
  const [edit, setEdit] = useState<{ info: BuildingInfo; file: File | null; note: string; auto?: Set<string> } | null>(null);

  const pick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.pdf,application/pdf,image/jpeg,image/png';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const mime = ledgerMime(f);
      if (!LEDGER_MIMES.has(mime)) return toast('PDF나 사진(JPG·PNG) 파일을 골라 주세요.', true);
      if (f.size > MAX_BYTES.ledger) return toast('파일이 너무 커요(30MB까지).', true);
      if (mime !== 'application/pdf') {
        setEdit({ info: { ...building }, file: f, note: '사진 파일은 글자를 읽을 수 없어요. 아래 칸을 건축물대장을 보며 직접 적어 주세요.' });
        return;
      }
      // 열 수 없는 PDF(암호 등)도 파일은 붙여 두고 칸만 직접 적게 한다
      const r = await runBusy('건축물대장 읽는 중', () => readLedgerPdf(f).catch(() => null));
      if (r === undefined) return;
      if (r === null) {
        setEdit({ info: { ...building }, file: f, note: '이 PDF는 열 수 없어 글자를 읽지 못했어요(암호가 걸린 파일 등). 아래 칸을 건축물대장을 보며 직접 적어 주세요. 파일은 그대로 같이 저장돼요.' });
        return;
      }
      const n = Object.keys(r.info).length;
      const note = !r.hasText
        ? '이 PDF는 스캔한 그림이라 글자를 읽을 수 없어요. 아래 칸을 직접 적어 주세요.'
        : n === 0
          ? '건축물대장 칸을 찾지 못했어요. 아래 칸을 직접 적어 주세요.'
          : `건축물대장에서 ${n}칸을 읽었어요(「자동」 표시). 건축물대장과 맞는지 확인하고, 빈 칸은 필요하면 적은 뒤 「저장」을 눌러 주세요.`;
      // 새 건축물대장에서 칸을 읽었으면 그 값만으로 새로 채운다(예전 건물 값이 남아 섞이지 않게).
      // 하나도 못 읽었으면(스캔 PDF 등) 지금 값을 두고 직접 고친다.
      setEdit({ info: n > 0 ? { ...r.info } : { ...building }, file: f, note, auto: n > 0 ? new Set(Object.keys(r.info)) : undefined });
    };
    input.click();
  };

  const download = async () => {
    if (!ledger) return;
    const blob = await runBusy('건축물대장 받는 중', async () => {
      const u = (await api.urls(pid, [{ kind: 'ledger', id: ledger.id }])).urls[0]?.url;
      if (!u) throw new Error('건축물대장 파일이 아직 서버에 없어요. 다시 올려 주세요.');
      return fetchFile(u);
    });
    if (blob) saveBlob(blob, ledger.name);
  };

  return (
    <section class="box dash-building" aria-labelledby="building-h">
      <div class="dash-item-head" style="margin:0 0 8px">
        <h2 id="building-h" style="margin:0">
          건물 정보
        </h2>
        <button class={`btn ${filled.length ? 'btn-secondary' : 'btn-primary'}`} type="button" onClick={pick}>
          건축물대장 올리기
        </button>
      </div>
      {filled.length === 0 ? (
        <p class="small muted" style="margin:0">
          아직 건물 정보가 없어요. 정부24에서 받은 건축물대장 PDF를 올리면 주소·사용승인일 등이 자동으로 채워져요.
        </p>
      ) : (
        <dl class="dash-dl">
          {filled.map((f) => (
            <div key={f.key}>
              <dt>{f.label}</dt>
              <dd>{keepNumber(String(building[f.key] ?? ''))}</dd>
            </div>
          ))}
        </dl>
      )}
      <div class="link-row" style="margin-top:8px">
        <button class="link" type="button" onClick={() => setEdit({ info: { ...building }, file: null, note: '' })}>
          {filled.length ? '건물 정보 고치기' : '직접 적기'}
        </button>
        {ledger && view.ledgerUploaded && (
          <button class="link" type="button" onClick={download}>
            건축물대장 받기
          </button>
        )}
      </div>
      {view.ledgerPending && (
        <p class="notice" style="margin:8px 0 0">
          새 건축물대장 파일이 아직 다 올라가지 않았어요. 「건축물대장 올리기」로 다시 올려 주세요.
          {ledger && view.ledgerUploaded ? ' 「건축물대장 받기」는 예전 파일이에요.' : ''}
        </p>
      )}
      {edit && (
        <BuildingEditor
          pid={pid}
          init={edit.info}
          auto={edit.auto}
          file={edit.file}
          note={edit.note}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            props.onChanged();
          }}
        />
      )}
    </section>
  );
}

function BuildingEditor(props: { pid: string; init: BuildingInfo; auto?: Set<string>; file: File | null; note: string; onClose(): void; onSaved(): void }) {
  const [info, setInfo] = useState<BuildingInfo>(props.init);
  const save = async () => {
    const building = cleanBuilding(info);
    const f = props.file;
    const ok = await runBusy('저장하는 중', async (progress) => {
      if (!f) {
        await api.building(props.pid, { building });
        return true;
      }
      progress('건축물대장 올리는 중', 0, 1);
      const mime = ledgerMime(f);
      const meta = { id: newId(), name: f.name || '건축물대장.pdf', mime, size: f.size, sha256: await sha256Hex(f) };
      await api.building(props.pid, { building, ledger: meta });
      const t = await api.uploadUrl(props.pid, { kind: 'ledger', id: meta.id, sha256: meta.sha256, size: meta.size, mime });
      if (!t.done) {
        await putFile(t.url!, t.headers ?? {}, f);
        await api.done(props.pid, { kind: 'ledger', id: meta.id, sha256: meta.sha256, size: meta.size });
      }
      return true;
    });
    if (!ok) return;
    toast(f ? '건물 정보와 건축물대장을 저장했어요.' : '건물 정보를 저장했어요.');
    props.onSaved();
  };
  return (
    <BottomSheet title="건물 정보" onClose={props.onClose} closeLabel="그만두기">
      {props.note && <p class={props.note.includes('읽었어요') ? 'small' : 'notice'}>{props.note}</p>}
      {props.file && <p class="small muted">올릴 파일: {props.file.name}</p>}
      <div class="dash-building-form">
        {BUILDING_FIELDS.map((f) => (
          <label class="field" key={f.key}>
            <span>
              {f.label}
              {f.hint && <span class="cap"> {f.hint}</span>}
              {props.auto?.has(f.key) && <span class="dash-auto">자동</span>}
            </span>
            <input class="input" value={info[f.key] ?? ''} maxLength={200} onInput={(e) => setInfo({ ...info, [f.key]: e.currentTarget.value })} />
          </label>
        ))}
      </div>
      <div class="btn-row" style="margin-top:16px">
        <button class="btn btn-primary" type="button" onClick={save}>
          저장
        </button>
      </div>
    </BottomSheet>
  );
}
