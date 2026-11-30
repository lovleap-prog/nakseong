// 불러오기 탭 — hwpx / 엑셀 / CSV 파일이나 자유 형식 붙여넣기를 표로 바꿔 확인 후 등록.
// "각 계 담당자가 편한 형식으로 적어 보내면 자동으로 들어간다" 를 담당하는 화면.
import { h, toast, confirmDialog, clear } from '../lib/dom.js';
import { CATEGORY, newActivity, newAfterSchool, today, WEEKDAY } from '../model.js';
import { parseFreeText, parseTable, findMonthContext } from '../lib/textparse.js';
import { readHwpx } from '../lib/hwpx-read.js';
import { readXlsx } from '../lib/xlsx-read.js';
import { putMany, audit, currentUser, isAdmin, list } from '../store.js';
import { fillOwners, suggestOwner, matchSources, AUTO_FILL_FLOOR, mergeLessons, FIXED_SOURCE } from '../matcher.js';
import { normalizeActivity, normalizeField, describeChange } from '../lib/notation.js';
import { rejoinSplitTitles, markDuplicates, dupLabel } from '../importdup.js';
import { newLesson } from '../model.js';
import { looksLikeHoliday } from '../lib/holidays.js';
import { confCls, confLabel } from './staffbox.js';

const FIELDS = [
  ['date', '날짜', 'date'],
  ['endDate', '종료', 'date'],
  ['time', '시간', 'text'],
  ['title', '활동명', 'text'],
  ['target', '대상', 'text'],
  ['place', '장소', 'text'],
  ['owner', '담당', 'text'],
  ['dept', '부서', 'text'],
];

export function renderImporter(ctx) {
  const st = ctx.state.importer || (ctx.state.importer = { rows: [], mode: 'activities', source: 'text' });
  // 선생님도 제 교육활동을 한꺼번에 올린다. 올린 것은 '확인 대기' 로 들어가 승인 뒤에 달력에 뜬다.
  // 방과후 강좌·구글시트 연동은 관리자 몫이다(방과후는 서버 규칙도 관리자만 쓴다).
  const admin = isAdmin();
  if (!admin) st.mode = 'activities';
  const preview = h('div', { class: 'preview' });

  const paste = h('textarea', {
    class: 'input', rows: 8,
    placeholder: [
      '담당자가 보낸 내용을 그대로 붙여넣으세요. 형식은 자유롭습니다.',
      '',
      '예)',
      '9월 22일(월)',
      ' - 1~2교시 3학년 안전교육 (시청각실, 김민수 선생님)',
      ' - 전교생 아침독서 08:40',
      '9/24~9/26 5학년 현장체험학습 경주',
      '2026-09-23 교직원 협의회 15:00 회의실 교무기획부',
    ].join('\n'),
  });

  const yearInput = h('input', { class: 'input sm', type: 'number', value: String(new Date().getFullYear()), title: '연도가 없는 날짜에 적용할 연도' });
  const fileInput = h('input', { type: 'file', class: 'sr-file', accept: '.hwpx,.xlsx,.csv,.tsv,.txt' });

  /** 기준 연도 입력값 위에, 문서에서 찾은 연·월을 덧씌운다. */
  const docContext = (text) => {
    const found = findMonthContext(text) || {};
    // 업무분장 명단을 함께 넘긴다. 괄호 안에 홀로 선 두세 글자가 그 명단에 있으면
    // 담당자로 본다. 명단에 없는 낱말까지 이름으로 치면 '한글축전' 이 담당이 된다.
    const names = list('staff').map((x) => String(x.name || '').trim()).filter((x) => x.length >= 2);
    return { year: found.year || +yearInput.value, month: found.month, names };
  };

  const setRows = (rows, source) => {
    // 재량휴업일·개천절 같은 줄은 교육활동이 아니라 학사일정이다.
    // 체크를 꺼 두기만 한다. 지우지 않는 것은, 학교에 따라 그 날 돌봄을 적기도 해서다.
    // 쉼표로 갈라진 활동명을 먼저 잇는다. '장애이해, 인권, 학교폭력 예방교육' 이 세 건이 되던 것.
    const { rows: joined, merged } = rejoinSplitTitles(rows);
    st.rows = joined.map((r) => ({ ...r, _include: !looksLikeHoliday(r.title) }));
    st.source = source;
    // 업무분장표와 과거 사례로 담당자를 채운다. 확신이 낮으면 제안만 남는다.
    const { filled, hinted, recalled } = fillOwners(st.rows);
    // 표기를 맞춘다 — 3~6년 · 3-6년 · 3~6학년 이 한 문서 안에 섞여 들어온다.
    // 되살린 장소·대상까지 맞추려고 채운 뒤에 한다(예전에 '년' 으로 배워 둔 것이 있다).
    const fixes = [];
    st.rows = st.rows.map((r) => {
      const { next, changes } = normalizeActivity(r);
      fixes.push(...changes);
      return next;
    });
    // 앱에 이미 있는 것은 체크를 꺼 둔다. 내보낸 월간 계획을 수합해 다시 올리면
    // 처음부터 있던 활동이 한 번 더 들어가 두 개씩 서던 것.
    const dup = markDuplicates(st.rows);
    drawPreview();
    if (!rows.length) { toast('읽어들일 일정을 찾지 못했습니다. 형식을 확인해 주세요.', 'warn'); return; }
    const extra = filled || hinted
      ? ` 담당자 ${filled}건 자동 입력${hinted ? `, ${hinted}건 제안` : ''}.`
      : '';
    const back = recalled ? ` 전에 적으신 장소·대상 ${recalled}건을 되살렸습니다.` : '';
    const off = st.rows.filter((r) => !r._include).length;
    const offNote = off ? ` 쉬는 날 ${off}건은 체크를 꺼 두었습니다(학사일정 탭에서 올리세요).` : '';
    const fixNote = fixes.length
      ? ` 표기 ${fixes.length}곳을 맞췄습니다(${describeChange(fixes[0])}${fixes.length > 1 ? ' 등' : ''}).`
      : '';
    const dupNote = dup.inApp || dup.inBatch
      ? ` ${[dup.inApp ? `앱에 이미 있는 ${dup.inApp}건` : '', dup.inBatch ? `서로 겹친 ${dup.inBatch}건` : ''].filter(Boolean).join(', ')}은 체크를 꺼 두었습니다.`
      : '';
    const joinNote = merged ? ` 쉼표로 갈라진 활동명 ${merged}건을 이어 붙였습니다.` : '';
    toast(`${st.rows.length}건을 읽었습니다.${dupNote}${joinNote}${extra}${back}${fixNote}${offNote} 내용을 확인한 뒤 등록하세요.`, 'ok');
  };

  const handleFile = async (file) => {
    if (!file) return;
    const name = file.name.toLowerCase();
    try {
      if (name.endsWith('.hwpx')) {
        const { paragraphs, tables } = await readHwpx(file);
        // 월중계획은 날짜 칸에 '일' 숫자만 있고 연·월은 제목에 있다. 문서 전체에서 먼저 찾는다.
        const ctxDoc = docContext(paragraphs.join('\n') + ' ' + tables.flat(2).join(' '));
        const fromTables = tables.flatMap((t) => parseTable(t, ctxDoc));
        const rows = fromTables.length ? fromTables : parseFreeText(paragraphs.join('\n'), ctxDoc);
        setRows(rows.map((r) => ({ ...r, source: 'hwpx' })), 'hwpx');
      } else if (name.endsWith('.xlsx')) {
        const grid = await readXlsx(file);
        setRows(parseTable(grid, docContext(grid.flat().join(' '))).map((r) => ({ ...r, source: 'xlsx' })), 'xlsx');
      } else if (name.endsWith('.csv') || name.endsWith('.tsv') || name.endsWith('.txt')) {
        const text = await file.text();
        if (name.endsWith('.txt')) {
          setRows(parseFreeText(text, docContext(text)).map((r) => ({ ...r, source: 'text' })), 'text');
        } else {
          const sep = name.endsWith('.tsv') ? '\t' : ',';
          const grid = parseCsv(text.replace(/^\uFEFF/, ''), sep);
          setRows(parseTable(grid, docContext(text)).map((r) => ({ ...r, source: 'csv' })), 'csv');
        }
      } else if (name.endsWith('.hwp')) {
        toast('구버전 .hwp 는 바로 읽을 수 없습니다. 한글에서 [다른 이름으로 저장] → "HWPX 문서"로 저장해 올려주세요.', 'warn');
      } else {
        toast('지원하지 않는 형식입니다. hwpx · xlsx · csv · txt 를 올려주세요.', 'warn');
      }
    } catch (e) {
      console.error(e);
      toast(e.message || '파일을 읽지 못했습니다.', 'warn');
    }
  };

  fileInput.addEventListener('change', () => { handleFile(fileInput.files[0]); fileInput.value = ''; });

  const drop = h('div', { class: 'drop' },
    h('div', { class: 'drop-icon' }, '\u{1F4C4}'),
    h('p', {}, h('strong', {}, '한글(.hwpx) · 엑셀(.xlsx) · CSV 파일'), '을 여기로 끌어다 놓거나'),
    h('button', { class: 'btn', onClick: () => fileInput.click() }, '파일 고르기'),
    fileInput,
    h('p', { class: 'muted small' }, '표가 있으면 표를, 없으면 문단 글을 해석합니다.'));

  ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); handleFile(e.dataTransfer.files[0]); });

  function drawPreview() {
    clear(preview);
    if (!st.rows.length) {
      preview.appendChild(h('div', { class: 'empty' }, '아직 읽어들인 내용이 없습니다.'));
      return;
    }
    const asMode = st.mode === 'afterschool';
    preview.appendChild(h('div', { class: 'sec-head' },
      h('h3', {}, `미리보기 ${st.rows.length}건`),
      h('div', { class: 'row gap' },
        admin ? h('div', { class: 'seg' },
          h('button', { class: `seg-btn${!asMode ? ' on' : ''}`, onClick: () => { st.mode = 'activities'; drawPreview(); } }, '교육활동으로 등록'),
          h('button', { class: `seg-btn${asMode ? ' on' : ''}`, onClick: () => { st.mode = 'afterschool'; drawPreview(); } }, '방과후 강좌로 등록')) : null,
        h('button', { class: 'btn btn-sm', onClick: () => { st.rows = []; drawPreview(); } }, '비우기'))));

    preview.appendChild(asMode ? afterPreviewTable(st.rows) : activityPreviewTable(st.rows));

    const needDate = st.rows.filter((r) => r._include && !r.date).length;
    const autoApprove = h('input', { type: 'checkbox', checked: isAdmin() });
    // 손으로 고친 담당·계·분류를 기억해 둔다. 다음에 같은 활동이 오면 그대로 잡는다.
    // 학습 사례는 학교가 함께 쓰는 자료라 관리자만 저장할 수 있다(서버 규칙). 교사
    // 화면에 켜 두었더니 교육활동은 들어가고 그 다음 줄에서 막혀, 다 들어간 것을
    // 실패한 줄 알고 다시 올리는 일이 생겼다. 관리자에게만 보인다.
    const learn = h('input', { type: 'checkbox', checked: true });

    preview.appendChild(h('div', { class: 'submit-bar' },
      needDate && !asMode ? h('span', { class: 'warn-text' }, `날짜가 비어 있는 행이 ${needDate}건 있습니다.`) : null,
      !asMode ? h('button', {
        class: 'btn btn-sm',
        title: '업무분장표와 과거 사례로 빈 담당자를 다시 채웁니다',
        onClick: () => {
          const { filled, hinted, recalled } = fillOwners(st.rows);
          drawPreview();
          const got = filled || hinted || recalled;
          toast(got
            ? `담당자 ${filled}건 입력, ${hinted}건 제안${recalled ? `, 장소·대상 ${recalled}건 되살림` : ''}`
            : '채울 만한 담당자를 찾지 못했습니다.', got ? 'ok' : 'warn');
        },
      }, '담당자 다시 채우기') : null,
      isAdmin() ? h('label', { class: 'check' }, autoApprove, '등록과 동시에 승인') : null,
      !asMode && admin ? h('label', {
        class: 'check',
        title: '활동명 → 담당·계·분류·장소·대상 을 기억합니다. 다음 달에 같은 활동이 오면 그대로 채웁니다. [설정] → 담당자 자동 매칭에서 지울 수 있습니다.',
      }, learn, '고친 내용 기억하기') : null,
      h('button', {
        class: 'btn btn-primary',
        onClick: async () => {
          const rows = st.rows.filter((r) => r._include);
          if (!rows.length) return toast('등록할 행을 선택해 주세요.', 'warn');
          if (!asMode && rows.some((r) => !r.date)) return toast('날짜가 빈 행이 있습니다. 채우거나 체크를 해제해 주세요.', 'warn');
          const again = rows.filter((r) => r._dup).length;
          const warnDup = again ? `\n\n그 가운데 ${again}건은 앱에 이미 있는 것과 같습니다. 그래도 함께 올리면 두 개씩 들어갑니다.` : '';
          if (!(await confirmDialog((admin ? `${rows.length}건을 등록할까요?` : `${rows.length}건을 제출할까요? 관리자 승인 뒤에 달력에 반영됩니다.`) + warnDup,
            again ? { danger: true, okText: '그래도 올리기' } : {}))) return;

          const me = currentUser();
          if (asMode) {
            const progs = rows.map((r) => newAfterSchool({
              name: r.title, time: r.time, grade: r.target, room: r.place,
              teacher: r.owner, note: r.detail || '', weekdays: guessWeekdays(r),
            }));
            try {
              await putMany('afterschool', progs);
            } catch (e) {
              console.error(e);
              toast(e.message || '올리지 못했습니다.', 'warn');
              return;
            }
            try { await audit('방과후일괄등록', `${progs.length}건`, null, { count: progs.length, source: st.source }); } catch (e) { console.error(e); }
            toast(`방과후 강좌 ${progs.length}건을 등록했습니다.`, 'ok');
            ctx.go('afterschool');
          } else {
            const approve = isAdmin() && autoApprove.checked;
            const acts = rows.map((r) => newActivity({
              date: r.date, endDate: r.endDate || '', time: r.time || '',
              title: r.title, detail: r.detail || '', target: r.target || '',
              place: r.place || '', owner: r.owner || me.name, dept: r.dept || me.dept,
              category: r.category || 'academic',
              source: r.source || st.source,
              createdBy: me.name,
              status: approve ? 'approved' : 'pending',
              reviewedBy: approve ? me.name : '',
              reviewedAt: approve ? new Date().toISOString() : '',
              _raw: r._raw || '',
            }));
            try {
              await putMany('activities', acts);
            } catch (e) {
              console.error(e);
              toast(e.message || '올리지 못했습니다.', 'warn');
              return;                   // 미리보기를 그대로 두어 다시 누를 수 있게 한다.
            }
            // 여기서부터는 곁가지다. 막혀도 교육활동은 이미 들어갔으니 실패로 보이면 안 된다.
            try { await audit('일괄등록', `${acts.length}건`, null, { count: acts.length, source: st.source, approved: approve }); } catch (e) { console.error(e); }
            let learned = 0;
            if (admin && learn.checked) {
              try { learned = await learnFromRows(rows); } catch (e) { console.error(e); }
            }
            const learnNote = learned ? ` 담당·분류·장소·대상 ${learned}가지를 기억했습니다.` : '';
            toast((approve ? `${acts.length}건을 등록·승인했습니다.` : `${acts.length}건을 제출했습니다. ${admin ? '승인함' : '[내 제출]'}에서 확인하세요.`) + learnNote, 'ok');
            ctx.go(approve ? 'monthly' : 'approvals');
          }
          st.rows = [];
        },
      }, asMode ? '방과후 강좌로 등록' : (admin ? '등록하기' : '제출(확인 요청)'))));
  }

  drawPreview();

  // 구글시트 연동 (sheets/Code.gs 를 웹앱으로 배포한 주소)
  const urlIn = h('input', {
    class: 'input', value: localStorage.getItem('sam.sheetUrl') || '',
    placeholder: 'https://script.google.com/macros/s/.../exec',
  });
  const pullSheet = async () => {
    const url = urlIn.value.trim();
    if (!url) return toast('구글시트 웹앱 주소를 입력해 주세요.', 'warn');
    localStorage.setItem('sam.sheetUrl', url);
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`서버 응답 ${res.status}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '시트를 읽지 못했습니다.');
      setRows(parseTable(data.rows, docContext(data.rows.flat().join(' '))).map((r) => ({ ...r, source: 'sheet' })), 'sheet');
    } catch (e) {
      console.error(e);
      toast('구글시트를 불러오지 못했습니다: ' + e.message + ' — 시트를 CSV로 내려받아 올리는 방법도 있습니다.', 'warn');
    }
  };

  return h('div', { class: 'view' },
    admin ? null : h('p', { class: 'note' },
      '맡은 업무·교육활동을 한꺼번에 올리는 곳입니다. 파일을 올리거나 받은 글을 붙여넣고 [읽어들이기] → ',
      '표에서 확인·수정 → [제출]. 관리자 승인 뒤에 달력에 반영됩니다. 낸 것은 [내 제출] 에서 볼 수 있습니다.'),
    h('div', { class: 'import-grid' },
      h('section', { class: 'sec' },
        h('div', { class: 'sec-head' }, h('h3', {}, '1. 파일 올리기')),
        drop),
      h('section', { class: 'sec' },
        h('div', { class: 'sec-head' },
          h('h3', {}, '1. 또는 그냥 붙여넣기'),
          h('label', { class: 'check' }, '기준 연도', yearInput)),
        paste,
        h('div', { class: 'row gap' },
          h('button', {
            class: 'btn btn-primary',
            onClick: () => setRows(parseFreeText(paste.value, docContext(paste.value)).map((r) => ({ ...r, source: 'text' })), 'text'),
          }, '읽어들이기'),
          h('button', { class: 'btn', onClick: () => { paste.value = ''; } }, '지우기')))),

    !admin ? null : h('section', { class: 'sec' },
      h('div', { class: 'sec-head' }, h('h3', {}, '1. 또는 구글시트에서 가져오기')),
      h('p', { class: 'note' },
        '쓰시던 ', h('strong', {}, '월간·주간 시트를 그대로 둔 채'), ' 받아옵니다. ',
        '시트에서 ', h('strong', {}, '[교육활동 → 정리하기]'), ' 를 누른 뒤 여기서 [가져오기] 를 누르세요. ',
        '처음 한 번은 시트에 스크립트를 붙여넣고 웹앱으로 배포해야 합니다 — ',
        h('code', {}, 'docs/SETUP-sheets.md'), ' 에 한 단계씩 적어 두었습니다.'),
      h('div', { class: 'row gap' },
        urlIn,
        h('button', { class: 'btn btn-primary', onClick: pullSheet }, '가져오기'))),

    h('section', { class: 'sec' }, preview));
}

function activityPreviewTable(rows) {
  return h('div', { class: 'table-wrap' },
    h('table', { class: 'tbl tbl-edit' },
      h('thead', {}, h('tr', {},
        h('th', {}, '등록'),
        ...FIELDS.map(([, label]) => h('th', {}, label)),
        h('th', {}, '분류'), h('th', {}, '원문'))),
      h('tbody', {}, ...rows.map((r) => h('tr', { class: `${r._include ? '' : 'row-off'}${r._dup ? ' row-dup' : ''}` },
        h('td', { class: 'reg-cell' }, h('input', {
          type: 'checkbox', checked: r._include,
          onChange: (e) => { r._include = e.target.checked; e.target.closest('tr').classList.toggle('row-off', !r._include); },
        }),
        // 이미 있는 것 — 왜 꺼졌는지, 앱의 것과 무엇이 다른지 그 자리에서 보인다.
        // 그래도 올려야 하면 체크를 다시 켜면 된다.
        r._dup
          ? h('span', { class: 'dup-tag', title: [dupLabel(r._dup), ...r._dup.diffs].join('\n') },
            r._dup.where === 'app' ? '이미 있음' : '위와 같음',
            r._dup.diffs.length ? h('small', {}, ` · ${r._dup.diffs.map((x) => x.replace(/\(.*$/, '')).join(', ')}`) : null)
          : null),
        ...FIELDS.map(([key, , type]) => h('td', {},
          h('input', {
            class: `cell ${!r[key] && key === 'date' ? 'cell-warn' : ''}`, type: type || 'text', value: r[key] || '',
            onChange: (e) => {
              // 칸을 고칠 때도 같은 규칙으로 맞춘다(학년·교시는 하이픈, 시각은 물결).
              r[key] = normalizeField(key, e.target.value.trim());
              e.target.value = r[key];
              e.target.classList.toggle('cell-warn', key === 'date' && !r[key]);
            },
          }),
          key === 'owner' ? suggestChip(r) : null)),
        h('td', {}, h('select', {
          class: 'cell', onChange: (e) => { r.category = e.target.value; r._catTouched = true; },
        }, ...Object.entries(CATEGORY).map(([k, v]) => h('option', { value: k, selected: r.category === k }, v)))),
        h('td', { class: 'raw' }, r._raw || ''))))));
}

/**
 * 등록한 줄에서 '활동명 → 담당·계·분류·장소·대상' 을 기억한다.
 *
 * 선생님이 미리보기에서 고친 것이 곧 정답이다. 그것을 흘려보내지 않고 쌓아두면
 * 다음 달에는 같은 활동이 저절로 제자리에 들어간다. 시간표의 [기본 시간표] 와 같은 뜻이다.
 *
 * 날짜와 시간은 기억하지 않는다. 그 둘이야말로 달마다 달라지는 것이고,
 * 월중계획에는 적혀 들어오기 때문이다.
 */
async function learnFromRows(rows) {
  const pairs = rows
    .filter((r) => r.title && (r.owner || r.dept || r.category || r.place || r.target))
    .map((r) => ({
      title: r.title, owner: r.owner || '', dept: r.dept || '',
      category: r.category || '', place: r.place || '', target: r.target || '',
    }));
  if (!pairs.length) return 0;
  const { rows: merged, added, bumped } = mergeLessons(list('lessons'), pairs, FIXED_SOURCE);
  if (!added && !bumped) return 0;
  await putMany('lessons', merged.map((m) => (m.id ? m : newLesson(m))));
  return added + bumped;
}

/** 확신이 낮아 자동으로 넣지 않은 추천은 눌러서 넣을 수 있게 칩으로 보여준다. */
function suggestChip(r) {
  const hit = r._suggested;
  if (!hit || !hit.owner) return null;
  if (r.owner === hit.owner) {
    return h('span', { class: `chip-sug ${confCls(hit.confidence)}`, title: hit.reason },
      hit.strict ? '콕 규칙' : `자동 · ${confLabel(hit.confidence)}`);
  }
  if (r.owner) return null;
  return h('button', {
    class: 'chip-sug is-click', title: `${hit.reason}\n눌러서 넣기`,
    onClick: (e) => {
      r.owner = hit.owner;
      if (hit.dept && !r.dept) r.dept = hit.dept;
      const td = e.target.closest('td');
      td.querySelector('input.cell').value = hit.owner;
      e.target.replaceWith(h('span', { class: `chip-sug ${confCls(hit.confidence)}`, title: hit.reason }, `자동 · ${confLabel(hit.confidence)}`));
    },
  }, `제안: ${hit.owner}`);
}

function afterPreviewTable(rows) {
  return h('div', { class: 'table-wrap' },
    h('table', { class: 'tbl tbl-edit' },
      h('thead', {}, h('tr', {}, ...['등록', '강좌명', '시간', '대상', '장소', '강사', '요일(추정)'].map((t) => h('th', {}, t)))),
      h('tbody', {}, ...rows.map((r) => h('tr', { class: r._include ? '' : 'row-off' },
        h('td', {}, h('input', {
          type: 'checkbox', checked: r._include,
          onChange: (e) => { r._include = e.target.checked; e.target.closest('tr').classList.toggle('row-off', !r._include); },
        })),
        ...['title', 'time', 'target', 'place', 'owner'].map((key) => h('td', {},
          h('input', { class: 'cell', value: r[key] || '', onChange: (e) => { r[key] = e.target.value.trim(); } }))),
        h('td', {}, guessWeekdays(r).map((w) => WEEKDAY[w]).join('·') || '—'))))));
}

/** 방과후 강좌 행에서 요일 추정: 원문에 '월수금' 같은 표기가 있으면 잡아낸다. */
function guessWeekdays(r) {
  const src = `${r._raw || ''} ${r.detail || ''} ${r.time || ''} ${r.title || ''}`;
  const found = new Set();
  const m = src.match(/[월화수목금토일]{2,}/);
  if (m) for (const ch of m[0]) found.add(WEEKDAY.indexOf(ch));
  else {
    for (let i = 1; i <= 5; i++) {
      if (new RegExp(`(?:^|[^가-힣])${WEEKDAY[i]}요일`).test(src)) found.add(i);
    }
  }
  return [...found].filter((i) => i >= 0).sort();
}

/**
 * CSV 를 칸 격자로. 따옴표 안의 줄바꿈은 칸 안의 줄바꿈이다.
 *
 * 엑셀은 한 칸에 두 줄을 적으면 CSV 로 저장할 때 그 칸을 따옴표로 감싸고 줄바꿈을
 * 그대로 둔다. 예전에는 파일을 먼저 줄마다 자르고 나서 따옴표를 봐서, 월간 계획의
 * '활동 하나,(줄바꿈)활동 둘' 칸이 두 줄로 갈라져 둘째 활동이 사라졌다.
 */
function parseCsv(text, sep) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  const endCell = () => { row.push(cur.trim()); cur = ''; };
  const endRow = () => { endCell(); if (row.some((c) => c !== '')) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) endCell();
    else if (c === '\n') endRow();
    else if (c === '\r') { /* \r\n 의 \r — 줄 끝은 \n 에서 센다 */ }
    else cur += c;
  }
  if (cur !== '' || row.length) endRow();
  return rows;
}

export { today };
