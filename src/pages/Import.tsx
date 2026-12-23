import { useState } from 'react';
import { Download } from 'lucide-react';
import { t } from '../i18n.ts';
import { downloadCsv, parseCsv, send, type Row } from '../lib.tsx';
import { Button, Dialog, Field, FileInput, FormDialog } from '../ui.tsx';

interface Column { key: string; title: string; names: string[]; type?: 'number' | 'money'; example: string | number }
type Kind = 'customers' | 'materials' | 'suppliers';
const COLUMNS: Record<Kind, Column[]> = {
  suppliers: [
    { key: 'name', title: 'Name', names: ['name', 'supplier', 'company', 'supplier name', 'company name', 'ስም'], example: 'Example Paper Shop' },
    { key: 'contact_person', title: 'Contact person', names: ['contact person', 'contact'], example: 'Example Person' },
    { key: 'phone', title: 'Phone', names: ['phone', 'phone number', 'mobile', 'telephone', 'ስልክ'], example: '0900 000 000' },
    { key: 'supplies', title: 'Sells', names: ['sells', 'supplies', 'category', 'categories'], example: 'Paper, Packaging' },
    { key: 'tin', title: 'TIN', names: ['tin', 'tin number'], example: '' },
    { key: 'address', title: 'Address', names: ['address', 'location', 'አድራሻ'], example: 'Merkato, Addis Ababa' },
    { key: 'bank_details', title: 'Bank account', names: ['bank account', 'bank', 'account'], example: '' },
    { key: 'notes', title: 'Notes', names: ['notes', 'note', 'remark'], example: '' },
  ],
  customers: [
    { key: 'name', title: 'Name', names: ['name', 'customer', 'company', 'customer name', 'company name', 'ስም'], example: 'Example Company' },
    { key: 'contact_person', title: 'Contact person', names: ['contact person', 'contact'], example: 'Example Person' },
    { key: 'phone', title: 'Phone', names: ['phone', 'phone number', 'mobile', 'telephone', 'ስልክ'], example: '0900 000 000' },
    { key: 'alt_phone', title: 'Other phone', names: ['other phone', 'alternate phone', 'phone 2'], example: '' },
    { key: 'email', title: 'Email', names: ['email', 'e-mail'], example: '' },
    { key: 'tin', title: 'TIN', names: ['tin', 'tin number'], example: '' },
    { key: 'address', title: 'Address', names: ['address', 'location', 'አድራሻ'], example: 'Bole, Addis Ababa' },
    { key: 'source', title: 'Source', names: ['source'], example: 'Walk-in' },
    { key: 'notes', title: 'Notes', names: ['notes', 'note', 'remark'], example: '' },
  ],
  materials: [
    { key: 'name', title: 'Name', names: ['name', 'material', 'item', 'item name', 'ስም'], example: 'Glossy paper 150 g' },
    { key: 'category', title: 'Category', names: ['category'], example: 'Paper' },
    { key: 'unit', title: 'Unit', names: ['unit'], example: 'sheet' },
    { key: 'opening', title: 'Quantity', names: ['quantity', 'qty', 'stock', 'in stock', 'ብዛት'], type: 'number', example: 500 },
    { key: 'reorder_level', title: 'Reorder level', names: ['reorder level', 'reorder', 'minimum', 'min'], type: 'number', example: 100 },
    { key: 'unit_cost', title: 'Unit cost (birr)', names: ['unit cost (birr)', 'unit cost', 'cost', 'price'], type: 'money', example: 14 },
    { key: 'supplier', title: 'Supplier', names: ['supplier'], example: '' },
    { key: 'location', title: 'Location', names: ['location', 'shelf'], example: 'Shelf A' },
  ],
};

export function ImportDialog({ kind, onClose }: { kind: Kind; onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [problem, setProblem] = useState('');
  const [result, setResult] = useState<{ added: number; skipped: { row: number; reason: string }[] } | null>(null);
  const columns = COLUMNS[kind];
  async function read(file: File | undefined) {
    setRows(null); setProblem('');
    if (!file) return;
    if (!/\.(csv|txt|tsv)$/i.test(file.name)) return setProblem(t('Choose a CSV file. In Excel, use File, Save As, then “CSV UTF-8”.'));
    const [head = [], ...body] = parseCsv(await file.text());
    const positions = columns.map((column) => head.findIndex((title) => column.names.includes(title.trim().toLowerCase())));
    if (positions[0] < 0) return setProblem(t('The first row needs a column called Name'));
    setRows(body.map((cells) => Object.fromEntries(columns.map((column, index) => {
      const cell = (cells[positions[index]] ?? '').trim();
      if (!column.type) return [column.key, cell];
      const number = Number(cell.replace(/[,\s]/g, '') || 0);
      return [column.key, column.type === 'money' ? Math.round(number * 100) : number];
    }))));
  }
  if (result) return (
    <Dialog title={t('Import finished')} onClose={onClose}><div className="dialog-body"><p>{t('{n} added.', { n: result.added })} {result.skipped.length > 0 && t('{n} skipped.', { n: result.skipped.length })}</p>
      {result.skipped.length > 0 && <ul className="rows">{result.skipped.slice(0, 100).map((item) => <li key={item.row}><span>{t('Row {n}', { n: item.row })}</span><span className="muted">{item.reason}</span></li>)}</ul>}</div>
      <footer><Button kind="primary" onClick={onClose}>{t('Close')}</Button></footer></Dialog>
  );
  return (
    <FormDialog title={kind === 'customers' ? t('Import customers') : kind === 'suppliers' ? t('Import suppliers') : t('Import materials')} submit={rows ? t('Import {n} rows', { n: rows.length }) : t('Import')} onClose={onClose}
      onSubmit={async () => { if (!rows?.length) { setProblem(t('Choose a file first')); return false; } setResult(await send('POST', `/import/${kind}`, { rows })); return false; }}>
      {problem && <div className="notice bad" role="alert">{problem}</div>}
      <p>{t('Save your Excel list as CSV, with these column titles in the first row:')} <strong>{columns.map((column) => column.title).join(', ')}</strong>. {t('Only Name is required.')}</p>
      <div><Button icon={Download} onClick={() => downloadCsv(`${kind}-example`, columns.map((column) => column.title), [columns.map((column) => column.example)])}>{t('Download an example file')}</Button></div>
      <Field label={t('CSV file')}><FileInput accept=".csv,.txt,.tsv,text/csv" onPick={read} /></Field>
      {rows && <p className="muted">{t('{n} rows found. The first is “{name}”.', { n: rows.length, name: rows[0]?.name ?? '—' })} {kind === 'customers' && t('Customers whose phone is already saved are skipped.')}</p>}
    </FormDialog>
  );
}
