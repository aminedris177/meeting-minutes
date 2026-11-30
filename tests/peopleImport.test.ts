// v1.10.0: استيراد دليل الأشخاص (Excel ولصق) — الربط، المطابقة، التعارض، الرفض، الموبايل، ومفيش مسح.
import readXlsxFile from 'read-excel-file/node';
import { describe, expect, it } from 'vitest';
import { exportBackup, restoreBackup, BACKUP_FORMAT, type BackupFile } from '../src/db/backup';
import { addPerson, applyPeopleImport } from '../src/db/repos/people';
import { AppDB } from '../src/db/schema';
import type { Person } from '../src/db/types';
import { cellText, normalizeEmail, normalizePhone } from '../src/domain/contact';
import { autoMap, detectHeader, firstSheet, guessByContent, pastedTable, planCounts, planImport, tableRows, type ImportRow } from '../src/domain/peopleImport';
import { buildPeopleTemplate } from '../src/export/peopleTemplate';
import { freshDb, freshDbName } from './helpers';

const person = (p: Partial<Person> & { name: string }): Person => ({ id: p.name, title: '', position: '', email: '', phone: '', active: true, createdAt: 1, ...p });
const rowsOf = (table: (string | number | null)[][]) => {
  const { map, hasHeader } = autoMap(table);
  return tableRows(table, map, hasHeader);
};

describe('column mapping', () => {
  it('detects Arabic and English headers', () => {
    expect(detectHeader(['الاسم', 'اللقب', 'المسمى/القسم', 'الإيميل', 'الموبايل'])).toEqual({ name: 0, title: 1, position: 2, email: 3, phone: 4 });
    expect(detectHeader(['Full Name', 'Department', 'E-mail', 'Mobile Number'])).toEqual({ name: 0, position: 1, email: 2, phone: 3 });
    expect(detectHeader(['Phone', 'Email:', 'Name'])).toEqual({ phone: 0, email: 1, name: 2 });
    expect(detectHeader(['م/ شخص أول', 'قسم'])).toBeNull();
  });

  it('guesses pasted columns from their content', () => {
    expect(guessByContent([['شخص أول', 'قسم', 'a@x.com', '01012345678']])).toEqual({ name: 0, position: 1, email: 2, phone: 3 });
    expect(guessByContent([['٠١٠١٢٣٤٥٦٧٨', 'شخص', 'mailto:b@x.com']])).toEqual({ phone: 0, name: 1, email: 2 });
  });

  it('reads only the first sheet of read-excel-file output', () => {
    expect(firstSheet([{ sheet: 'a', data: [['x']] }, { sheet: 'b', data: [['y']] }])).toEqual([['x']]);
    expect(firstSheet([['x'], ['y']])).toEqual([['x'], ['y']]);
  });
});

describe('cells, emails and mobiles', () => {
  it('turns Excel numbers into text without losing digits', () => {
    expect(cellText(1012345678)).toBe('1012345678');
    expect(cellText(201012345678)).toBe('201012345678');
    expect(cellText(1.012345678e9)).toBe('1012345678');
  });

  it('normalizes mobiles to international format', () => {
    const p = (x: string | number) => normalizePhone(x).phone;
    expect(p('01012345678')).toBe('+201012345678');
    expect(p('010 1234-5678')).toBe('+201012345678');
    expect(p('٠١٠١٢٣٤٥٦٧٨')).toBe('+201012345678');
    expect(p(1012345678)).toBe('+201012345678'); // Excel شال الصفر
    expect(p('1012345678')).toBe('+201012345678');
    expect(p('1.012345678E+09')).toBe('+201012345678'); // صيغة علمية كنص
    expect(p('1012345678.0')).toBe('+201012345678');
    expect(p(201012345678)).toBe('+201012345678');
    expect(p('00201012345678')).toBe('+201012345678');
    expect(p('+20 101 234 5678')).toBe('+201012345678');
    expect(p('+44 7700 900123')).toBe('+447700900123');
    expect(p('0223456789')).toBe('+20223456789'); // أرضي
    expect(normalizePhone('12345')).toEqual({ phone: '12345', ok: false });
    expect(normalizePhone('')).toEqual({ phone: '', ok: true });
  });

  it('cleans emails (mailto, spaces, case, angle brackets)', () => {
    expect(normalizeEmail(' mailto:A.B@X.COM ')).toBe('a.b@x.com');
    expect(normalizeEmail('Name <x@y.com>')).toBe('x@y.com');
    expect(normalizeEmail('a @ b.com')).toBe('a@b.com');
  });
});

describe('matching plan', () => {
  const existing = [
    person({ name: 'أسامة سعيد', email: 'osama@x.com', phone: '+201000000001', active: true }),
    person({ name: 'فاطمة الزهراء', title: 'م/', position: '' }),
    person({ name: 'عُلا مصطفى', active: false }),
  ].map((p, i) => ({ ...p, id: 'p' + i }));

  it('matches Arabic names ignoring titles, hamza/taa/yaa forms, diacritics and extra spaces', () => {
    const rows = rowsOf([
      ['الاسم', 'القسم'],
      ['م/ فاطمه   الزهراء', 'الجودة'],
      ['د/ علا  مصطفي', ''],
    ]);
    const plan = planImport(rows, existing);
    expect(plan.map((p) => p.kind)).toEqual(['update', 'update']);
    expect(plan[1]).toMatchObject({ person: { id: 'p2' }, fills: { title: 'د/' } });
    expect(plan[0]).toMatchObject({ kind: 'update', person: { id: 'p1' }, fills: { position: 'الجودة' } });
  });

  it('matches by email before the name', () => {
    const plan = planImport(rowsOf([['Name', 'Email'], ['اسم مختلف تماماً', 'OSAMA@x.com']]), existing);
    expect(plan[0]).toMatchObject({ kind: 'same', person: { id: 'p0' } });
  });

  it('reports conflicts when email or mobile differ, and fills only empty fields', () => {
    const plan = planImport(rowsOf([['Name', 'Email', 'Mobile', 'Department'], ['أسامة سعيد', 'other@x.com', '01099999999', 'الإنتاج']]), existing);
    expect(plan[0]).toMatchObject({
      kind: 'conflict',
      fills: { position: 'الإنتاج' },
      conflicts: [
        { field: 'email', current: 'osama@x.com', incoming: 'other@x.com' },
        { field: 'phone', current: '+201000000001', incoming: '+201099999999' },
      ],
    });
  });

  it('rejects rows without a name, with a bad email, or duplicated in the file; empty rows are skipped', () => {
    const rows = rowsOf([
      ['الاسم', 'الإيميل'],
      ['', 'x@y.com'],
      ['شخص جديد', 'not-an-email'],
      ['شخص تاني', 'two@x.com'],
      [null, null],
      ['شخص تالت', 'TWO@x.com'],
      ['أ/ شخص تاني', ''],
    ]);
    const plan = planImport(rows, existing);
    expect(plan.map((p) => (p.kind === 'rejected' ? p.reason : p.kind))).toEqual(['noName', 'badEmail', 'new', 'duplicate', 'duplicate']);
    expect(rows.map((r) => r.line)).toEqual([2, 3, 4, 6, 7]);
    expect(planCounts(plan)).toMatchObject({ new: 1, rejected: 4 });
  });
});

describe('applying the import', () => {
  it('adds, fills, resolves conflicts by choice, activates on request, and never deletes', async () => {
    const d = freshDb();
    const a = await addPerson({ name: 'شخص أول', title: '', position: '', email: 'one@x.com', phone: '+201000000001' }, d);
    const b = await addPerson({ name: 'شخص تاني', title: 'م/', position: 'قسم', email: '' }, d);
    await d.people.update(b.id, { active: false });
    const c = await addPerson({ name: 'شخص مش في الملف', title: '', position: '', email: '' }, d);
    const table = [
      ['الاسم', 'الإيميل', 'الموبايل', 'القسم'],
      ['شخص أول', 'new@x.com', '01011111111', 'الإنتاج'],
      ['شخص تاني', 'two@x.com', '', ''],
      ['د/ شخص جديد', 'NEW3@x.com', 1012345678, 'الصيانة'],
      ['', 'bad', '', ''],
    ];
    const { map, hasHeader } = autoMap(table);
    const plan = planImport(tableRows(table, map, hasHeader), await d.people.toArray());
    expect(plan.map((p) => p.kind)).toEqual(['conflict', 'update', 'new', 'rejected']);

    // من غير اختيار: الموجود بيفضل
    const before = await d.people.count();
    const r = await applyPeopleImport(plan, { takeNew: new Set(['0:phone']), activate: new Set([1]) }, d);
    expect(r).toEqual({ added: 1, updated: 2, rejected: 1 });
    expect(await d.people.count()).toBe(before + 1);
    expect(await d.people.get(a.id)).toMatchObject({ email: 'one@x.com', phone: '+201011111111', position: 'الإنتاج' });
    expect(await d.people.get(b.id)).toMatchObject({ email: 'two@x.com', title: 'م/', position: 'قسم', active: true });
    expect(await d.people.get(c.id)).toBeTruthy();
    const added = (await d.people.toArray()).find((p) => p.name === 'شخص جديد')!;
    expect(added).toMatchObject({ title: 'د/', email: 'new3@x.com', phone: '+201012345678', position: 'الصيانة', active: true });

    // تاني مرة بنفس الملف: مفيش تكرار
    const again = planImport(tableRows(table, map, hasHeader), await d.people.toArray());
    const r2 = await applyPeopleImport(again, {}, d);
    expect(r2.added).toBe(0);
    expect(await d.people.count()).toBe(before + 1);
  });

  it('inactive people stay inactive unless “activate” is ticked', async () => {
    const d = freshDb();
    const p = await addPerson({ name: 'غير نشط', title: '', position: '', email: '' }, d);
    await d.people.update(p.id, { active: false });
    const plan = planImport(rowsOf([['Name', 'Email'], ['غير نشط', 'x@x.com']]), await d.people.toArray());
    await applyPeopleImport(plan, {}, d);
    expect(await d.people.get(p.id)).toMatchObject({ email: 'x@x.com', active: false });
  });
});

describe('old “paste list” still works', () => {
  const pasted = (text: string): ImportRow[] => rowsOf(pastedTable(text));

  it('names only (with numbering and titles)', () => {
    const rows = pasted('1. م/ شخص أول\n2) د/ شخص ثاني\n\n- شخص ثالث');
    expect(rows.map((r) => [r.title, r.name])).toEqual([
      ['م/', 'شخص أول'],
      ['د/', 'شخص ثاني'],
      ['', 'شخص ثالث'],
    ]);
  });

  it('name + department copied from Excel, and existing names are not duplicated', async () => {
    const rows = pasted('م/ شخص أول\tقسم الإنتاج\nشخص ثاني\t');
    expect(rows.map((r) => [r.title, r.name, r.position])).toEqual([
      ['م/', 'شخص أول', 'قسم الإنتاج'],
      ['', 'شخص ثاني', ''],
    ]);
    const d = freshDb();
    await addPerson({ name: 'شخص ثاني', title: '', position: '', email: '' }, d);
    const res = await applyPeopleImport(planImport(rows, await d.people.toArray()), {}, d);
    expect(res).toEqual({ added: 1, updated: 0, rejected: 0 });
    expect(await d.people.count()).toBe(2);
  });

  it('now also takes email and mobile columns', () => {
    const [r] = pasted('شخص\tقسم\tA@X.com\t01012345678');
    expect(r).toMatchObject({ name: 'شخص', position: 'قسم', email: 'a@x.com', phone: '+201012345678' });
  });
});

describe('template and schema 3', () => {
  it('template has the five columns, a text-formatted mobile column, and imports back', async () => {
    const bytes = buildPeopleTemplate();
    const table = firstSheet(await readXlsxFile(Buffer.from(bytes)));
    expect(detectHeader(table[0])).toEqual({ name: 0, title: 1, position: 2, email: 3, phone: 4 });
    const rows = rowsOf(table as (string | number | null)[][]);
    expect(rows[0]).toMatchObject({ phone: '+201000000000', email: 'name@example.com' });
    const { unzipSync, strFromU8 } = await import('fflate');
    const files = unzipSync(bytes);
    expect(strFromU8(files['xl/styles.xml'])).toContain('numFmtId="49"');
    expect(strFromU8(files['xl/worksheets/sheet1.xml'])).toMatch(/<col min="5" max="5"[^>]*style="\d+"/);
  });

  it('migrates people to schema 3 with an empty mobile, and old backups too', async () => {
    const name = freshDbName();
    const old = new AppDB(name, 2);
    await old.open();
    await old.people.add({ id: 'x', name: 'قديم', title: '', position: '', email: '', active: true, createdAt: 1 } as Person);
    old.close();
    const up = new AppDB(name);
    await up.open();
    expect(up.verno).toBe(3);
    expect(await up.people.get('x')).toMatchObject({ name: 'قديم', phone: '' });
    up.close();

    const d = freshDb();
    const backup: BackupFile = {
      format: BACKUP_FORMAT,
      schemaVersion: 2,
      appVersion: '1.9.0',
      exportedAt: '',
      tables: { org: [], people: [{ id: 'y', name: 'من نسخة', title: '', position: '', email: '', active: true, createdAt: 1 }], series: [], meetings: [], attendance: [], tasks: [], taskUpdates: [], decisions: [], registerItems: [], settings: [] },
    };
    await restoreBackup(backup, d);
    expect(await d.people.get('y')).toMatchObject({ phone: '' });
    await d.people.update('y', { phone: '+201012345678' });
    const b = await exportBackup('t', d);
    expect((b.tables.people as Person[])[0].phone).toBe('+201012345678');
  });
});
