/**
 * 「360 사진 넣기」(사무실 PC, 2026-12-30. 처음 이름은 「사진 모으기」) — 휴대폰 사진은 저절로 올라오고, 360 카메라 사진은 여기서 골라 넣는다.
 * 찍은 시각으로 자리를 찾고(lib/panoPair.ts), 확실하지 않은 것만 사람이 도면에서 고른다. 원본은 그대로 올린다.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { resizeToJpeg } from '../lib/images';
import { formatBytes } from '../lib/naming';
import { withLost, wireProjectOf } from '../lib/officePhotos';
import { officeClient } from '../lib/officeUpload';
import { checkPanoFile, panoTakenAt, type PanoBad } from '../lib/panoFile';
import { importPanos, lastOffset, knownPanos, type PanoImportResult, type PanoJob } from '../lib/panoImport';
import { clockGap, looksOff, offsetFromOne, pairPanos, type Pair } from '../lib/panoPair';
import { panoSpots, type PanoSpot } from '../lib/panoPin';
import { api } from '../lib/sync/api';
import { sha256Hex } from '../lib/sync/files';
import { MAX_BYTES, type ProjectView } from '../shared/sync-model';
import { friendly, useLeaveGuard } from './DashParts';
import { Thumb } from './DashFloor';
import { PanoSpotPicker, type Plans } from './PanoSpotPicker';
import { clock, thumbFile, ukey, type UrlMap } from './dashUtil';
import { confirmDialog, runBusy, toast, useBackToClose } from './ui';

interface Picked {
  key: string;
  file: File;
  takenAt: number | null;
}
const BAD_WORD: Record<PanoBad, string> = {
  raw: '카메라 원본 파일(.insp 등)이에요. 카메라 프로그램에서 JPG로 내보낸 다음 골라 주세요.',
  not360: '360 사진이 아니에요. 휴대폰 사진은 「휴대폰 사진 넣기」에서 넣어 주세요.',
  big: `${formatBytes(MAX_BYTES.photo)}보다 큰 파일이에요.`,
};
/** 처음에 보여 줄 줄 수 */
const SHOW = 3;

export function PanoImport(props: { pid: string; view: ProjectView; urls: UrlMap; plans: Plans; onChanged(): void | Promise<void>; onClose(): void }) {
  const { pid } = props;
  const view = useMemo(() => withLost(props.view), [props.view]);
  const spots = useMemo(() => panoSpots(view), [view]);
  const spotOf = useMemo(() => new Map(spots.map((s) => [s.pin.id, s])), [spots]);
  const planFloors = useMemo(() => new Set(view.sheets.filter((s) => s.kind === 'plan' && s.uploaded).map((s) => s.id)), [view]);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [bad, setBad] = useState<{ name: string; why: PanoBad }[]>([]);
  /** 이미 들어 있어 뺀 장수 */
  const [had, setHad] = useState(0);
  /** 사람이 고른 자리. null = 넣지 않기 */
  const [choice, setChoice] = useState<Map<string, string | null>>(new Map());
  const [offset, setOffset] = useState(0);
  /** 이번에 사람이 직접 맞춘 시계인가(지난번 것을 이어 쓴 것이면 어긋났는지 다시 본다) */
  const [byHand, setByHand] = useState(false);
  const [openAll, setOpenAll] = useState(false);
  const [openAsk, setOpenAsk] = useState(false);
  const [openOld, setOpenOld] = useState(false);
  /** 시계 맞추기: 자리를 알려 줄 사진 고르는 중 */
  const [fixing, setFixing] = useState(false);
  const [asIs, setAsIs] = useState(false);
  const [pickFor, setPickFor] = useState<{ key: string; fix: boolean } | null>(null);
  const [result, setResult] = useState<PanoImportResult | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // 작은 그림: 360 한 장을 펼치면 메모리 480MB → 한 장씩 차례로. 자리 찾기는 기다리지 않고 먼저 보인다
  const thumbs = useRef(new Map<string, Promise<Blob | null>>());
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const alive = useRef(true);
  const [images, setImages] = useState<Map<string, string>>(new Map());
  const made = useRef<string[]>([]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      made.current.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);
  const thumbOf = (key: string, file: Blob): Promise<Blob | null> => {
    const had = thumbs.current.get(key);
    if (had) return had;
    const job = chain.current.then(async () => {
      if (!alive.current || thumbs.current.get(key) !== job) return null;
      const blob = await resizeToJpeg(file, 960, 0.8).then((r) => r.blob, () => null);
      if (blob && alive.current) {
        const url = URL.createObjectURL(blob);
        made.current.push(url);
        setImages((m) => new Map(m).set(key, url));
      }
      return blob;
    });
    chain.current = job;
    thumbs.current.set(key, job);
    return job;
  };
  useLeaveGuard(picked.some((p) => choice.get(p.key) !== null));

  const pins = useMemo(() => spots.map((s) => s.pin), [spots]);
  /** 전에 넣은 360 사진 */
  const inside = useMemo(() => (view.panos?.photos ?? []).filter((p) => p.uploaded).map((p) => ({ pinId: p.pinId, takenAt: p.takenAt })), [view]);
  const pairs = useMemo(() => pairPanos(picked, pins, offset, inside), [picked, pins, offset, inside]);
  const takenOf = useMemo(() => new Map(picked.map((p) => [p.key, p.takenAt])), [picked]);
  const whereOf = (p: Pair): string | null => {
    const c = choice.get(p.key);
    return c === undefined ? p.pinId : c && spotOf.has(c) ? c : null;
  };
  const found = pairs.filter((p) => whereOf(p));
  // 고른 자리가 그사이 없어진 사진도 다시 여쭌다
  const open = pairs.filter((p) => !whereOf(p) && choice.get(p.key) !== null);
  const ask = open.filter((p) => p.why !== 'old');
  const old = open.filter((p) => p.why === 'old');
  const skipped = pairs.filter((p) => choice.get(p.key) === null);
  /**
   * 시계가 다른 것 같으면 그것부터 — 다른 단추는 숨긴다. 「그대로 보기」를 누르면 다시 묻지 않는다.
   * 한 장으로 맞춘 뒤에도 본다: 알려 준 자리가 한 칸 옆이면 나머지도 모두 한 칸씩 밀린다
   */
  const off = !asIs && choice.size === 0 && looksOff(pairs, pins, inside);
  // 사진이 들어갈 층에서 비는 자리. 시계만 보고는 알 수 없는 밀림도 여기에 드러난다(끝자리가 빈다)
  const hit = new Set([...found.map(whereOf), ...inside.map((p) => p.pinId)]);
  const floorsHit = new Set(found.map((p) => spotOf.get(whereOf(p)!)?.pin.sheetId));
  const blank = spots.filter((s) => floorsHit.has(s.pin.sheetId) && !hit.has(s.pin.id));
  /** 옛 화면에서 보통 사진처럼 다른 층으로 옮겨져 360 자리를 잃은 원본 */
  const stray = (view.panos?.photos ?? []).filter((p) => p.uploaded && !spotOf.has(p.pinId)).length;
  const time = (key: string) => {
    const t = takenOf.get(key);
    return t ? clock(t - offset) : '찍은 시각 모름';
  };

  const onFiles = async (list: File[]) => {
    const ok: Picked[] = [];
    const no: { name: string; why: PanoBad }[] = [];
    const known = knownPanos(view).name;
    let dup = 0;
    await runBusy('사진 읽는 중', async (progress) => {
      for (const [i, f] of list.entries()) {
        const why = await checkPanoFile(f, f.name, MAX_BYTES.photo);
        if (why) no.push({ name: f.name, why });
        else if (known.has(f.name)) dup += 1;
        else ok.push({ key: `p${i}`, file: f, takenAt: await panoTakenAt(f, f.name) });
        progress('사진 읽는 중', i + 1, list.length);
      }
    });
    ok.sort((a, b) => (a.takenAt ?? Infinity) - (b.takenAt ?? Infinity) || a.file.name.localeCompare(b.file.name, 'ko', { numeric: true }));
    thumbs.current = new Map();
    setImages(new Map());
    setBad(no);
    setHad(dup);
    setPicked(ok);
    setChoice(new Map());
    setOffset(lastOffset(view));
    setByHand(false);
    setResult(null);
    setOpenAll(false);
    setOpenAsk(false);
    setFixing(false);
    setAsIs(false);
    for (const p of ok) void thumbOf(p.key, p.file);
  };

  const choose = (pinId: string | null) => {
    const f = pickFor!;
    setPickFor(null);
    if (!f.fix) return setChoice(new Map(choice).set(f.key, pinId));
    const shot = picked.find((p) => p.key === f.key)!;
    const next = pinId === null ? null : offsetFromOne(shot, spotOf.get(pinId)!.pin, picked, pins);
    if (next === null) return toast('그 자리로는 맞출 수 없어요. 다른 사진으로 해 보세요.', true);
    setOffset(next);
    setByHand(true);
    setAsIs(false);
    setChoice(new Map());
    setFixing(false);
  };

  const run = async () => {
    const byKey = new Map(picked.map((p) => [p.key, p]));
    const jobs = found.map((p): PanoJob => {
      const x = byKey.get(p.key)!;
      return { key: p.key, file: x.file, name: x.file.name, takenAt: x.takenAt === null ? 0 : x.takenAt - offset, pinId: whereOf(p)! };
    });
    const res = await runBusy('360 사진 넣는 중', (progress) =>
      friendly(async () => {
        const now = (await api.get(pid)).view;
        return importPanos(pid, wireProjectOf(now.project!), now, jobs, { client: officeClient, sha256: sha256Hex, thumb: (j) => thumbOf(j.key, j.file), now: () => Date.now(), reread: async () => (await api.get(pid)).view }, (d, t) => progress('360 사진 넣는 중', d, t));
      }),
    );
    // 중간에 끊겼어도 들어간 사진은 화면에 보이게
    await props.onChanged();
    if (!res) return;
    const done = new Set([...res.added, ...res.already.map((a) => a.key), ...res.inTrash]);
    setPicked((l) => l.filter((p) => !done.has(p.key)));
    setResult(res);
    setOpenAll(false);
    // 자리를 보고 넣었으니 남은 몇 장을 두고 시계를 또 묻지 않는다
    setAsIs(true);
  };

  const close = async () => {
    const left = picked.length - skipped.length;
    if (left) {
      const ok = await confirmDialog({ title: '360 사진 넣기를 그만둘까요?', message: `아직 안 넣은 사진 ${left}장이 있어요. 사진은 이 PC에 그대로 있고, 고른 자리만 사라져요.`, confirmLabel: '그만두기', cancelLabel: '계속하기' });
      if (!ok) return;
    }
    props.onClose();
  };

  useBackToClose(true, () => void close());

  const phone = [...view.photos].filter((p) => p.uploaded);
  const strip = phone.slice(-SHOW).reverse();
  const filled = spots.filter((s) => s.photos.some((p) => p.uploaded)).length;
  const target = pickFor ? pairs.find((p) => p.key === pickFor.key) : null;
  const row = (p: Pair, spot: PanoSpot | null | undefined, note: string, action: string) => (
    <li key={p.key} data-testid={spot ? 'pano-row' : 'pano-ask-row'} data-key={p.key}>
      <button type="button" class="pano-row" onClick={() => setPickFor({ key: p.key, fix: false })}>
        <span class="thumb">{images.get(p.key) ? <img src={images.get(p.key)} alt="" /> : <span class="cap">불러오는 중…</span>}</span>
        <span class="main">
          {spot && <strong>{spot.title}</strong>}
          <span class="cap num">{time(p.key)}</span>
          {note && <span class="cap">{note}</span>}
        </span>
        <span class="go">{action}</span>
      </button>
    </li>
  );

  return (
    <section class="pano-gather" data-testid="pano-import">
      <div class="dash-item-head">
        <h2>360 사진 넣기</h2>
        <button class="btn btn-secondary" type="button" onClick={close}>
          ‹ 층별로 보기
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept=".jpg,.jpeg,.insp,.dng,image/jpeg"
        multiple
        hidden
        data-testid="pano-input"
        onChange={(e) => {
          const list = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = '';
          if (list.length) void onFiles(list);
        }}
      />

      <div class="pano-part">
        <h3>휴대폰 사진</h3>
        <p class="cap num" data-testid="phone-count">
          {view.counts.photos === 0 ? '아직 없어요. 휴대폰에서 찍으면 저절로 올라와요.' : phone.length < view.counts.photos ? `${view.counts.photos}장 가운데 ${phone.length}장이 올라왔어요` : `${phone.length}장이 올라왔어요`}
        </p>
        {strip.length > 0 && (
          <div class="pano-strip">
            {strip.map((p) => {
              const f = thumbFile(p);
              return (
                <span class="thumb" key={p.id}>
                  <Thumb src={f ? props.urls.get(ukey(f.kind, f.id)) : null} uploaded={p.uploaded} />
                </span>
              );
            })}
          </div>
        )}
      </div>

      <div class="pano-part">
        <h3>X6 사진</h3>
        {result && <Done result={result} picked={picked} />}
        {stray > 0 && (
          <p class="notice" data-testid="pano-stray">
            자리를 잃은 X6 사진이 {stray}장 있어요. 같은 사진을 다시 골라 넣으면 자리를 찾아 드려요.
          </p>
        )}
        {spots.length === 0 ? (
          <p class="cap">아직 360 자리가 없어요. 휴대폰에서 이 점검을 열고 「360 촬영」을 눌러 주세요. 도면에서 선 자리를 누르고 찍은 사진을 여기서 넣어요.</p>
        ) : picked.length === 0 ? (
          <>
            <p class="cap num" data-testid="spot-count">
              360 자리 {spots.length}곳 가운데 {filled}곳에 사진이 있어요
            </p>
            {had > 0 && <p class="notice">고른 사진 {had}장은 이미 들어 있어요.</p>}
            <BadFiles bad={bad} />
            <button class={`btn ${result ? 'btn-secondary' : 'btn-primary'} pano-main`} type="button" onClick={() => input.current?.click()}>
              {filled || result ? 'X6 사진 더 고르기' : 'X6 사진 고르기'}
            </button>
            {!result && <p class="cap">카메라에서 이 PC로 옮긴 사진을 한꺼번에 고르세요. 찍은 시각으로 자리를 찾아 드려요.</p>}
            {result && (
              <button class="btn btn-primary pano-main" type="button" onClick={props.onClose}>
                층별로 보기
              </button>
            )}
          </>
        ) : (
          <>
            <p class="cap num" data-testid="pano-count">
              {off || fixing ? `사진 ${picked.length}장을 골랐어요` : countText(picked.length, found.length)}
              {had > 0 ? `. ${had}장은 이미 들어 있어 뺐어요` : ''}
            </p>
            <BadFiles bad={bad} />
            {offset !== 0 && (
              <p class="notice" data-testid="clock-note">
                {clockGap(offset) ? `카메라 시계가 휴대폰보다 ${clockGap(offset)} ${offset > 0 ? '빨라서' : '느려서'} 맞췄어요. ` : byHand ? '알려 주신 자리에 맞췄어요. ' : '지난번에 맞춘 시계로 찾았어요. '}
                <button class="link" type="button" onClick={() => (setOffset(0), setByHand(false), setAsIs(false), setChoice(new Map()))}>
                  되돌리기
                </button>
              </p>
            )}
            {(off || fixing) && (
              <div class="box pano-fix" data-testid="clock-fix">
                <p>
                  <strong>{fixing ? '자리를 아는 사진 한 장을 누르세요.' : byHand ? '맞춘 뒤에도 사진과 자리가 어긋나 보여요.' : '카메라와 휴대폰의 시계가 다른 것 같아요.'}</strong>
                </p>
                {fixing ? (
                  <>
                    <div class="pano-strip many">
                      {picked
                        .filter((p) => p.takenAt !== null)
                        .map((p) => (
                          <button key={p.key} type="button" class="thumb" aria-label={`${time(p.key)}에 찍은 사진`} data-testid="fix-photo" onClick={() => setPickFor({ key: p.key, fix: true })}>
                            {images.get(p.key) ? <img src={images.get(p.key)} alt="" /> : <span class="cap">불러오는 중…</span>}
                          </button>
                        ))}
                    </div>
                    <button class="link" type="button" onClick={() => setFixing(false)}>
                      그만두기
                    </button>
                  </>
                ) : (
                  <>
                    <p>{byHand ? '자리가 확실한 다른 사진으로 한 번 더 맞춰 보세요.' : '사진 한 장만 자리를 골라 주시면 나머지를 맞춰요.'}</p>
                    <button class="btn btn-primary" type="button" onClick={() => setFixing(true)}>
                      {byHand ? '다른 한 장 고르기' : '한 장 고르기'}
                    </button>
                    <button class="link pano-more" type="button" onClick={() => setAsIs(true)}>
                      {byHand ? '이대로 보기 ›' : '맞추지 않고 그대로 보기 ›'}
                    </button>
                  </>
                )}
              </div>
            )}
            {!fixing && !off && (
              <>
                <ul class="pano-rows">{(openAll ? found : found.slice(0, SHOW)).map((p) => row(p, spotOf.get(whereOf(p)!), '', '바꾸기'))}</ul>
                {found.length > SHOW && !openAll && (
                  <button class="link pano-more" type="button" onClick={() => setOpenAll(true)}>
                    나머지 {found.length - SHOW}장 보기 ›
                  </button>
                )}
                {ask.length > 0 && (
                  <button class="link pano-more pano-red" type="button" aria-expanded={openAsk} data-testid="pano-ask" onClick={() => setOpenAsk(!openAsk)}>
                    {ask.length}장은 자리를 골라 주세요 ›
                  </button>
                )}
                {openAsk && ask.length > 0 && <ul class="pano-rows">{ask.map((p) => row(p, null, whyText(p, spotOf), '자리 고르기'))}</ul>}
                {blank.length > 0 && (
                  <p class="pano-blank" data-testid="pano-blank">
                    사진이 없는 자리 {blank.length}곳: {blank.slice(0, SHOW).map((s) => `${s.sheet?.name ?? ''} ${s.label}번`).join(', ')}
                    {blank.length > SHOW ? ' …' : ''}
                  </p>
                )}
                <button class="btn btn-primary pano-main btn-big" type="button" disabled={!found.length} onClick={run} data-testid="pano-run">
                  {found.length ? `X6 사진 ${found.length}장 넣기` : '자리를 고르면 넣을 수 있어요'}
                </button>
                {old.length > 0 && (
                  <button class="link pano-more" type="button" aria-expanded={openOld} data-testid="pano-old" onClick={() => setOpenOld(!openOld)}>
                    {old.length}장은 다시 찍은 자리라 뺐어요 ›
                  </button>
                )}
                {openOld && old.length > 0 && <ul class="pano-rows">{old.map((p) => row(p, null, whyText(p, spotOf), '자리 고르기'))}</ul>}
                {skipped.length > 0 && (
                  <button class="link pano-more" type="button" onClick={() => setChoice(new Map([...choice].filter(([, v]) => v !== null)))}>
                    넣지 않기로 한 {skipped.length}장 되돌리기
                  </button>
                )}
                {picked.length > 1 && (
                  <button class="link pano-more" type="button" onClick={() => setFixing(true)}>
                    자리가 모두 밀려 보이면 ›
                  </button>
                )}
              </>
            )}
          </>
        )}
      </div>
      {pickFor && target && (
        <PanoSpotPicker
          title={pickFor.fix ? '시계 맞추기' : `${time(pickFor.key)}에 찍은 사진`}
          spots={spots}
          planFloors={planFloors}
          plans={props.plans}
          image={images.get(pickFor.key) ?? null}
          note={pickFor.fix ? '이 한 장으로 나머지 사진의 자리를 맞춰요.' : whyText(target, spotOf)}
          near={pickFor.fix ? null : whereOf(target) ?? target.near}
          extra={pickFor.fix ? undefined : { label: '이 사진은 넣지 않기', run: () => choose(null) }}
          onPick={choose}
          onClose={() => setPickFor(null)}
        />
      )}
    </section>
  );
}

/** 자리를 찾은 장수 */
const countText = (all: number, found: number): string => (found === all ? `${all}장 모두 자리를 찾았어요` : found ? `${all}장 가운데 ${found}장은 자리를 찾았어요` : `${all}장 모두 자리를 골라 주세요`);

function whyText(p: Pair, spotOf: ReadonlyMap<string, PanoSpot>): string {
  const near = p.near ? `「${spotOf.get(p.near)?.title ?? ''}」` : '';
  switch (p.why) {
    case 'extra':
      return `${near}에서 한 장 더 찍었거나, 다음 자리를 안 누르고 찍었어요`;
    case 'have':
      return `${near}에는 이미 사진이 있어요`;
    case 'old':
      return `${near}를 다시 찍기 전 사진이에요`;
    case 'late':
      return `${near}를 누르고 한참 뒤에 찍었어요`;
    case 'close':
      return `${near}와 다른 자리를 거의 같이 눌렀어요. 어느 자리인지 골라 주세요`;
    case 'early':
      return '첫 자리를 누르기 전에 찍었어요';
    case 'notime':
      return '찍은 시각을 읽지 못했어요';
    default:
      return '';
  }
}

function BadFiles(props: { bad: { name: string; why: PanoBad }[] }) {
  const kinds = [...new Set(props.bad.map((b) => b.why))];
  return (
    <>
      {kinds.map((k) => {
        const list = props.bad.filter((b) => b.why === k);
        return (
          <p class="notice" key={k} data-testid="pano-bad">
            {list.length}개는 뺐어요({list.slice(0, 3).map((b) => b.name).join(', ')}
            {list.length > 3 ? ' …' : ''}). {BAD_WORD[k]}
          </p>
        );
      })}
    </>
  );
}

function Done(props: { result: PanoImportResult; picked: Picked[] }) {
  const { added, already, inTrash, gone, failed } = props.result;
  const nameOf = new Map(props.picked.map((p) => [p.key, p.file.name]));
  return (
    <div class="box" role="status" data-testid="pano-result">
      <p>
        <strong>{added.length ? `X6 사진 ${added.length}장을 넣었어요.` : '새로 넣은 사진이 없어요.'}</strong>
        {added.length > 0 && ' 도면의 네모를 누르면 돌려 볼 수 있어요.'}
      </p>
      {already.length > 0 && <p>{already.length}장은 이미 들어 있어요({[...new Set(already.map((a) => a.title))].slice(0, 3).join(', ')}).</p>}
      {inTrash.length > 0 && <p>{inTrash.length}장은 전에 뺀 사진이라 넣지 않았어요. 필요하면 화면 맨 아래 「휴지통」에서 되살려 주세요.</p>}
      {gone.length > 0 && <p style="color:var(--danger)">{gone.length}장은 그사이 휴대폰에서 지운 자리라 넣지 못했어요. 자리를 다시 골라 주세요.</p>}
      {failed.length > 0 && (
        <p style="color:var(--danger)">
          {failed.length}장은 넣지 못했어요: {failed.slice(0, 3).map((k) => nameOf.get(k)).join(', ')}
          {failed.length > 3 ? ' …' : ''}. 인터넷을 확인하고 다시 넣어 주세요.
        </p>
      )}
    </div>
  );
}
