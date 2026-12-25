import { useRef, useState } from 'react';
import { Database, Pencil, Plus, Trash2 } from '../icons.ts';
import { can, clock, formatTime, money, ROLES, SECTIONS, SERVICE_CATEGORIES, UNITS, type BankAccount, type RecipeLine, type Role, type Section, type Settings, type SpecGroup, weekday } from '../../shared/domain.ts';
import { lang, t } from '../i18n.ts';
import { Link, may, params, send, session, settings, toast, useApi, useDebounced, useUnsaved, type Row } from '../lib.tsx';
import { ActionButton, Button, checkFields, Choice, Choices, Empty, Field, FileInput, FormDialog, Loading, MoneyInput, NumberInput, Page, Panel, PasswordInput, SearchBox, Select, useGroups, usePages, GroupBody } from '../ui.tsx';
import { TelegramSettings } from './Telegram.tsx';

/** Half hours of a working day. */
const hours = () => Array.from({ length: 29 }, (_, index) => `${String(6 + Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`).map((time) => [time, clock(time, lang())] as [string, string]);

/** Each page has its own place in the menu. Everyone has an account page; the rest is for the owner. */
export function SettingsPage({ tab }: { tab: string }) {
  const pages: Record<string, [string, () => React.ReactNode]> = {
    ...(may('admin') ? { company: [t('Company'), Company], prices: [t('Price list'), Prices], staff: [t('Staff'), Staff], teams: [t('Teams'), Teams], telegram: [t('Telegram'), TelegramSettings], history: [t('Activity'), Activity], backup: [t('Backup'), Backup] } : {}), account: [t('My account'), Account],
  };
  const [title, Content] = pages[tab] ?? Object.values(pages)[0];
  return <Page title={title}><Content /></Page>;
}

function Company() {
  const people: Row[] = useApi('/people').data?.rows ?? [];
  const [form, setForm] = useState<Settings>(() => structuredClone(settings()));
  const set = (change: Partial<Settings>) => setForm((old) => ({ ...old, ...change }));
  const field = (key: 'company_name' | 'legal_name' | 'tin' | 'vat_no' | 'phone' | 'email' | 'address' | 'website' | 'pickup_hours') => ({ value: form[key] ?? '', onChange: (event: React.ChangeEvent<HTMLInputElement>) => set({ [key]: event.target.value }) });
  const account = (index: number, change: Partial<BankAccount>) => set({ bank_accounts: form.bank_accounts.map((item, i) => (i === index ? { ...item, ...change } : item)) });
  function pickLogo(file: File | undefined) {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 700_000) return toast(t('Use a PNG, JPG or WebP image smaller than 700 KB'));
    const reader = new FileReader();
    reader.onload = () => set({ logo: String(reader.result) });
    reader.readAsDataURL(file);
  }
  const fields = useRef<HTMLDivElement>(null);
  const unsaved = useUnsaved(form);
  const save = async () => { if (!checkFields(fields.current)) return; await send('PUT', '/settings', form); unsaved.saved(); window.dispatchEvent(new Event('session-changed')); toast(t('Settings saved')); };
  return (
    <div className="stack" ref={fields}>
      <Panel title={t('Printed on every proforma')}><div className="panel-body fields">
        <Field label={t('Company name')}><input required {...field('company_name')} /></Field><Field label={t('Registered name')} hint={t('As on the trade licence, if different')}><input {...field('legal_name')} /></Field>
        <Field label={t('TIN')}><input inputMode="numeric" {...field('tin')} /></Field><Field label={t('VAT registration number')}><input {...field('vat_no')} /></Field>
        <Field label={t('Phone')}><input type="tel" {...field('phone')} /></Field><Field label={t('Email')}><input type="email" {...field('email')} /></Field>
        <Field label={t('Address')}><input {...field('address')} /></Field><Field label={t('Website')}><input {...field('website')} /></Field>
        <Field label={t('Pickup hours')} className="full" hint={t('Shown in the job ready message sent to customers')}><input placeholder="Mon–Sat, 8:30 AM – 6:00 PM" {...field('pickup_hours')} /></Field>
        <div className="field full"><span className="label">{t('Logo')}</span><div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}><div className="doc-logo" style={{ minWidth: 200, minHeight: 72 }}>{form.logo ? <img src={form.logo} alt="" style={{ height: 44 }} /> : <span className="wordmark">{form.company_name}</span>}</div><FileInput accept="image/png,image/jpeg,image/webp" aria-label={t('Upload logo')} onPick={pickLogo} /></div><span className="hint">{t('Shown on black. Until you upload a file, the logo is loaded from your website.')}</span></div>
      </div></Panel>
      <Panel title={t('Accounts customers pay into')}><div className="panel-body stack">
        {form.bank_accounts.map((item, index) => <div key={index} className="fields" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', alignItems: 'end' }}>
          <Field label={t('Bank or wallet')}><input value={item.bank} placeholder="CBE, Telebirr…" onChange={(event) => account(index, { bank: event.target.value })} /></Field><Field label={t('Account number')}><input value={item.number} onChange={(event) => account(index, { number: event.target.value })} /></Field><Field label={t('Account holder')}><input value={item.holder} onChange={(event) => account(index, { holder: event.target.value })} /></Field>
          <div><Button kind="quiet" icon={Trash2} onClick={() => set({ bank_accounts: form.bank_accounts.filter((_, i) => i !== index) })}>{t('Remove')}</Button></div></div>)}
        <div><Button icon={Plus} onClick={() => set({ bank_accounts: [...form.bank_accounts, { bank: '', number: '', holder: form.legal_name || form.company_name }] })}>{t('Add account')}</Button></div></div></Panel>
      <Panel title={t('Rules for proformas, jobs and stock')}><div className="panel-body fields">
        <Field label={t('VAT rate (%)')} hint={t('Use 0 if the company does not charge VAT')}><NumberInput value={form.vat_rate} onChange={(value) => set({ vat_rate: value ?? 0 })} /></Field><Field label={t('Days valid')}><NumberInput value={form.valid_days} onChange={(value) => set({ valid_days: value ?? 0 })} /></Field>
        <Field label={t('Advance payment (%)')} hint={t('Use 0 to leave it off the proforma')}><NumberInput value={form.deposit_percent} onChange={(value) => set({ deposit_percent: value ?? 0 })} /></Field>
        <Choice label={t('Jobs that wait for the advance')} value={form.deposit_for} options={[['all', t('Every job')], ['gp', t('Only when designed by GP')]]} onChange={(value) => set({ deposit_for: value as Settings['deposit_for'] })} />
        <Field label={t('Default design fee (birr)')} hint={t('Used when designed by GP')}><MoneyInput value={form.design_fee || null} onChange={(value) => set({ design_fee: value ?? 0 })} /></Field>
        <Choice label={t('Reprints and extra material')} value={form.extra_material} options={[['ask', t('Ask first'), t('The manager or finance approves each one')], ['take', t('Take it and write why'), t('Work does not wait. The manager and finance are told.')]]} onChange={(value) => set({ extra_material: value as Settings['extra_material'] })} />
        <Field label={t('Remind sales about Telegram after (minutes)')} hint={t('A customer who gets no answer for this long is on the Today page. After twice as long the sales manager is told too. Use 0 for no reminder.')}><NumberInput value={form.telegram_wait} onChange={(value) => set({ telegram_wait: value ?? 0 })} /></Field>
        <Choice label={t('Count the whole stock')} value={form.count_every} options={[['week', t('Every week')], ['month', t('Every month')], ['off', t('No reminder')]]} onChange={(value) => set({ count_every: value as Settings['count_every'] })} />
        {form.count_every !== 'off' && <><Field label={t('Counting day')} hint={form.count_every === 'month' ? t('The first one of each month') : undefined}><Select value={String(form.count_day)} options={[1, 2, 3, 4, 5, 6, 0].map((day) => [String(day), weekday(day, lang())] as [string, string])} onChange={(value) => set({ count_day: Number(value) })} /></Field>
          <Field label={t('Count from')}><Select value={form.count_from} options={hours()} onChange={(value) => set({ count_from: value })} /></Field>
          <Field label={t('Count until')} hint={t('From the first hour, the stock keeper does not see the stock numbers until the count is sent')}><Select value={form.count_to} options={hours()} onChange={(value) => set({ count_to: value })} /></Field></>}
        {form.count_every !== 'off' && <Field label={t('Who counts')} hint={t('A stock keeper, somebody in finance, or the admin')}><Select value={form.count_by ? String(form.count_by) : ''} empty={t('Every stock keeper')} options={people.filter((person) => can(person.role, 'stock.count')).map((person) => [String(person.id), person.name] as [string, string])} onChange={(value) => set({ count_by: value ? Number(value) : null })} /></Field>}
        <Field label={t('Terms')} className="full"><textarea rows={4} value={form.terms} onChange={(event) => set({ terms: event.target.value })} /></Field></div></Panel>
      <div><ActionButton kind="primary" run={save}>{t('Save settings')}</ActionButton></div>
    </div>
  );
}

function ServiceDialog({ service, onClose }: { service?: Row; onClose: () => void }) {
  const { data: matData } = useApi('/materials');
  const materials: Row[] = matData?.rows ?? [];
  const [form, setForm] = useState({
    name: service?.name ?? '', category: service?.category ?? 'Printing', unit: service?.unit ?? 'pcs',
    price: (service?.price || null) as number | null, design_fee: (service?.design_fee || null) as number | null,
    active: service ? Boolean(service.active) : true,
    pricing_mode: service?.pricing_mode ?? 'auto', auto_max_qty: (service?.auto_max_qty ?? null) as number | null,
    options: structuredClone(service?.options ?? []) as SpecGroup[],
    recipe: structuredClone(service?.recipe ?? []) as RecipeLine[],
  });
  const [draftChoice, setDraftChoice] = useState<Record<number, string>>({});
  const setGroup = (index: number, patch: Partial<SpecGroup>) => setForm((old) => ({ ...old, options: old.options.map((g, i) => (i === index ? { ...g, ...patch } : g)) }));
  const addChoice = (index: number) => {
    const val = (draftChoice[index] ?? '').trim();
    if (!val) return;
    const g = form.options[index];
    if (!g.choices.includes(val)) setGroup(index, { choices: [...g.choices, val] });
    setDraftChoice((old) => ({ ...old, [index]: '' }));
  };
  const setRecipe = (index: number, patch: Partial<RecipeLine>) => setForm((old) => ({ ...old, recipe: old.recipe.map((r, i) => (i === index ? { ...r, ...patch } : r)) }));
  return (
    <FormDialog wide title={service ? t('Edit price') : t('New service')} submit={t('Save')} onClose={onClose} onSubmit={() => send(service ? 'PUT' : 'POST', service ? `/services/${service.id}` : '/services', { ...form, price: form.price ?? 0, design_fee: form.design_fee ?? 0 })}>
      <div className="fields">
        <Field label={t('Name')} className="full"><input required autoFocus value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
        <Field label={t('Category')}><Select value={form.category} options={SERVICE_CATEGORIES.map((name) => [name, t(name)] as [string, string])} onChange={(category) => setForm({ ...form, category })} /></Field>
        <Field label={t('Priced per')}><Select value={form.unit} options={UNITS} onChange={(unit) => setForm({ ...form, unit })} /></Field>
        <Choice label={t('Price')} value={form.pricing_mode} options={[['auto', t('Calculated from this list')], ['manager', t('Set by the sales manager each time')]]} onChange={(pricing_mode) => setForm({ ...form, pricing_mode })} />
        <Field label={t('Price before VAT (birr)')} hint={t('Leave empty if you price each job separately')}><MoneyInput value={form.price} onChange={(price) => setForm({ ...form, price })} /></Field>
        <Field label={t('Largest quantity to calculate')} hint={t('Bigger orders go to the sales manager. Leave empty for no limit.')}><NumberInput value={form.auto_max_qty} onChange={(auto_max_qty) => setForm({ ...form, auto_max_qty })} /></Field>
        <Field label={t('Design fee override (birr)')} hint={t('Leave empty to use company default')}><MoneyInput value={form.design_fee} onChange={(design_fee) => setForm({ ...form, design_fee })} /></Field>
      </div>
      <div className="stack">
        <div className="panel-head" style={{ padding: 0 }}><h3>{t('Product features')}</h3><Button kind="quiet" icon={Plus} onClick={() => setForm((old) => ({ ...old, options: [...old.options, { name: '', choices: [] }] }))}>{t('Add feature')}</Button></div>
        {form.options.length > 0 && <p className="hint">{t('What each choice adds to the price of one piece, in birr. Enter 0 when it costs nothing extra. While a price is missing, the sales manager sets the price.')}</p>}
        {form.options.map((group, idx) => (
          <div className="opt-group" key={idx}>
            <div className="opt-group-head">
              <input value={group.name} placeholder={t('For example: Paper weight')} onChange={(e) => setGroup(idx, { name: e.target.value })} />
              <button type="button" className="icon-button" aria-label={t('Remove')} onClick={() => setForm((old) => ({ ...old, options: old.options.filter((_, i) => i !== idx) }))}><Trash2 size={16} aria-hidden /></button>
            </div>
            <Select aria-label={t('How it is answered')} value={group.kind ?? ''} options={[['', t('One of the choices')], ['many', t('Several choices')], ['number', t('A number')], ['text', t('In words')]]} onChange={(kind) => setGroup(idx, { kind: (kind || undefined) as SpecGroup['kind'] })} />
            {group.kind !== 'number' && group.kind !== 'text' && <><div className="choice-prices">
              {group.choices.map((choice) => <div key={choice}><span>{t(choice)}</span>
                <MoneyInput aria-label={t('Extra for {name} (birr)', { name: t(choice) })} placeholder={t('No price')} value={group.prices?.[choice] ?? null} onChange={(extra) => { const { [choice]: _old, ...rest } = group.prices ?? {}; setGroup(idx, { prices: extra === null ? rest : { ...rest, [choice]: extra } }); }} />
                <button type="button" className="icon-button" aria-label={t('Remove {name}', { name: t(choice) })} onClick={() => setGroup(idx, { choices: group.choices.filter((name) => name !== choice) })}><Trash2 size={16} aria-hidden /></button></div>)}
            </div>
            <div className="add-opt" style={{ display: 'flex', gap: 6 }}>
              <input value={draftChoice[idx] ?? ''} placeholder={t('Add choice')} onChange={(e) => setDraftChoice((old) => ({ ...old, [idx]: e.target.value }))}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addChoice(idx); } }} />
              <Button onClick={() => addChoice(idx)}>{t('Add')}</Button>
            </div></>}
          </div>
        ))}
      </div>
      <div className="stack">
        <div className="panel-head" style={{ padding: 0 }}><h3>{t('Material recipe')}</h3><Button kind="quiet" icon={Plus} onClick={() => setForm((old) => ({ ...old, recipe: [...old.recipe, { material_name: '', per_qty: 1, qty: 1, waste_percent: 5 }] }))}>{t('Add material')}</Button></div>
        {form.recipe.map((line, idx) => (
          <div className="recipe-row" key={idx}>
            <Field label={t('Material')}>
              <Select value={line.material_id ? String(line.material_id) : ''} empty={line.material_name || t('Choose material')}
                options={materials.map((m) => [String(m.id), m.name, m.unit] as [string, string, string])}
                onChange={(val) => { const found = materials.find((m) => String(m.id) === val); setRecipe(idx, { material_id: found?.id ?? null, material_name: found?.name ?? line.material_name }); }} />
            </Field>
            <Field label={t('Used for')}>
              <Select value={line.when ? JSON.stringify([line.when.group, line.when.choice]) : ''} empty={t('Every choice')}
                options={form.options.flatMap((group) => group.choices.map((choice) => [JSON.stringify([group.name, choice]), t(choice)] as [string, string]))}
                onChange={(value) => { const [group, choice] = value ? JSON.parse(value) : []; setRecipe(idx, { when: group ? { group, choice } : undefined }); }} />
            </Field>
            <Field label={t('Needs')}><NumberInput value={line.qty} onChange={(qty) => setRecipe(idx, { qty: qty ?? 0 })} /></Field>
            <Field label={t('Per qty')}><NumberInput value={line.per_qty} onChange={(per_qty) => setRecipe(idx, { per_qty: per_qty ?? 1 })} /></Field>
            <Field label={t('Waste %')}><NumberInput value={line.waste_percent ?? 0} onChange={(waste_percent) => setRecipe(idx, { waste_percent: waste_percent ?? 0 })} /></Field>
            <button type="button" className="icon-button" aria-label={t('Remove')} onClick={() => setForm((old) => ({ ...old, recipe: old.recipe.filter((_, i) => i !== idx) }))}><Trash2 size={16} aria-hidden /></button>
          </div>
        ))}
      </div>
      <label className="check"><input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} />{t('Offer this on new proformas')}</label>
    </FormDialog>
  );
}
function Prices() {
  const { data, error } = useApi('/services');
  const [dialog, setDialog] = useState<Row | true | null>(null);
  const { groups, toggleAll } = useGroups('prices', data?.rows ?? []);
  if (!data) return <Loading error={error} />;
  return (
    <Panel title={t('Services')} side={<div className="actions">{toggleAll}<Button icon={Plus} onClick={() => setDialog(true)}>{t('New service')}</Button></div>}>
      <table className="table stackable"><thead><tr><th>{t('Service')}</th><th className="num">{t('Price before VAT')}</th><th /></tr></thead>{groups.map((group) => <GroupBody key={group.name} group={group} columns={3}>{(row) => <tr key={row.id}><td>{row.name}{row.info?.size && <span className="sub">{row.subcategory} · {row.info.size}</span>}{!row.active && <span className="sub">{t('Not offered')}</span>}{(row.options?.length > 0 || row.recipe?.length > 0) && <span className="sub">{row.options?.length ?? 0} {t('features')} · {row.recipe?.length ?? 0} {t('materials')}</span>}</td><td className="num">{row.pricing_mode === 'manager' ? <span className="muted">{t('Set per job')}</span> : row.price ? <>{money(row.price)} / {t(row.unit)}{row.options.some((group: SpecGroup) => group.choices.some((choice) => group.prices?.[choice] === undefined)) && <span className="sub">{t('Some choices have no price')}</span>}</> : <span className="muted">{t('No price yet')}</span>}</td><td style={{ gridColumn: '1 / -1' }}><div className="actions" style={{ justifyContent: 'flex-end' }}><Button kind="quiet" icon={Pencil} onClick={() => setDialog(row)}>{t('Edit')}</Button></div></td></tr>}</GroupBody>)}</table>
      {dialog && <ServiceDialog service={dialog === true ? undefined : dialog} onClose={() => setDialog(null)} />}
    </Panel>
  );
}

const ROLE_HELP: Record<Role, string> = {
  owner: 'Sees and changes everything, and approves purchases', manager: 'Everything sales does, and also sees costs, sets prices and approves changed proformas.',
  sales: 'Customers, opportunities, proformas, jobs and receiving payments. No costs, reports or expenses.',
  designer: 'Sees the jobs, adds the design and says that it is finished. No stock, prices or phone numbers.', production: 'Prints and finishes the jobs, and writes down the material. Never sees prices or phone numbers.', stock: 'Receives, gives out and counts the stock. Never sees prices or phone numbers.', finance: 'Payments, expenses, stock counts and reports. Cannot create proformas.',
};
function StaffDialog({ person, teams, onClose }: { person?: Row; teams: Row[]; onClose: () => void }) {
  const [form, setForm] = useState({ name: person?.name ?? '', username: person?.username ?? '', phone: person?.phone ?? '', role: (person?.role ?? 'sales') as Role, team_id: (person?.team_id ?? null) as number | null, active: person ? Boolean(person.active) : true, password: '' });
  const field = (key: 'name' | 'username' | 'phone' | 'password') => ({ value: form[key], onChange: (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: event.target.value }) });
  return (
    <FormDialog wide title={person ? t('Edit staff member') : t('New staff member')} submit={t('Save')} onClose={onClose} onSubmit={async () => { await send(person ? 'PUT' : 'POST', person ? `/staff/${person.id}` : '/staff', form); toast(t('Staff saved')); }}><div className="fields">
      <Field label={t('Name')}><input required autoFocus {...field('name')} /></Field><Field label={t('Phone')}><input type="tel" {...field('phone')} /></Field>
      <Field label={t('Username')}><input required disabled={Boolean(person)} autoCapitalize="none" autoComplete="off" {...field('username')} /></Field>
      <Field label={person ? t('New password') : t('Password')} hint={person ? t('Leave empty to keep the current one') : t('At least 8 characters')}><PasswordInput required={!person} minLength={8} autoComplete="new-password" {...field('password')} /></Field>
      <Field label={t('Team')} className="full" hint={t('Decides which changes this person is notified about')}><Select required value={form.team_id ? String(form.team_id) : ''} empty={t('Choose a team')} options={teams.map((team) => [String(team.id), t(team.name)])} onChange={(value) => setForm({ ...form, team_id: value ? Number(value) : null })} /></Field>
      <Choice label={t('What they may do')} value={form.role} options={Object.entries(ROLES).map(([key, label]) => [key, t(label), t(ROLE_HELP[key as Role])] as const)} onChange={(role) => setForm({ ...form, role: role as Role })} /></div>
      {person && <label className="check"><input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} />{t('Can sign in')}</label>}</FormDialog>
  );
}
function Staff() {
  const { data, error } = useApi('/staff');
  const [dialog, setDialog] = useState<Row | true | null>(null);
  if (!data) return <Loading error={error} />;
  return (
    <Panel title={t('Staff')} side={<Button icon={Plus} onClick={() => setDialog(true)}>{t('New staff member')}</Button>}>
      <table className="table stackable"><thead><tr><th>{t('Name')}</th><th>{t('Role')}</th><th>{t('Team')}</th><th /></tr></thead><tbody>{data.rows.map((row: Row) => <tr key={row.id}><td>{row.name}<span className="sub">{row.username}{!row.active && ` · ${t('Account closed')}`}</span></td><td>{t(ROLES[row.role as Role])}</td><td>{row.team ? t(row.team) : <span className="muted">{t('No team')}</span>}</td><td style={{ gridColumn: '1 / -1' }}><div className="actions" style={{ justifyContent: 'flex-end' }}><Button kind="quiet" icon={Pencil} onClick={() => setDialog(row)}>{t('Edit')}</Button></div></td></tr>)}</tbody></table>
      {dialog && <StaffDialog person={dialog === true ? undefined : dialog} teams={data.teams} onClose={() => setDialog(null)} />}
    </Panel>
  );
}
function TeamDialog({ team, people, onClose }: { team?: Row; people: Row[]; onClose: () => void }) {
  const [form, setForm] = useState({ name: team?.name ?? '', sections: (team?.sections ?? []) as string[], members: (team?.members ?? []).map((person: Row) => String(person.id)) as string[] });
  return (
    <FormDialog wide title={team ? t('Edit team') : t('New team')} submit={t('Save team')} onClose={onClose} onSubmit={async () => { await send(team ? 'PUT' : 'POST', team ? `/teams/${team.id}` : '/teams', { ...form, members: form.members.map(Number) }); toast(t('Team saved')); }}><div className="fields">
      <Field label={t('Team name')} className="full"><input required autoFocus placeholder={t('For example: Delivery')} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
      <Choices label={t('Gets notified about')} value={form.sections} options={Object.entries(SECTIONS).map(([key, label]) => [key, t(label)] as const)} onChange={(sections) => setForm({ ...form, sections })} />
      <Choices label={t('People in this team')} value={form.members} options={people.map((person) => [String(person.id), person.name, t(ROLES[person.role as Role])] as const)} onChange={(members) => setForm({ ...form, members })} />
      <p className="hint full">{t('A person is in one team at a time. What they may open still depends on their role, so prices never reach someone who may not see them.')}</p></div></FormDialog>
  );
}
function Teams() {
  const { data, error } = useApi('/teams');
  const [dialog, setDialog] = useState<Row | true | null>(null);
  const [removing, setRemoving] = useState<Row | null>(null);
  if (!data) return <Loading error={error} />;
  const rest = data.people.filter((person: Row) => !person.team_id);
  return (
    <Panel title={t('Teams')} side={<Button icon={Plus} onClick={() => setDialog(true)}>{t('New team')}</Button>}>
      <table className="table stackable"><thead><tr><th>{t('Team')}</th><th>{t('Gets notified about')}</th><th /></tr></thead><tbody>{data.rows.map((team: Row) => <tr key={team.id}>
        <td><strong>{t(team.name)}</strong><span className="sub">{team.members.map((person: Row) => person.name).join(', ') || t('Nobody yet')}</span></td>
        <td>{team.sections.map((section: Section) => t(SECTIONS[section])).join(', ') || <span className="muted">{t('Only what is meant for them')}</span>}</td>
        <td style={{ gridColumn: '1 / -1' }}><div className="actions" style={{ justifyContent: 'flex-end' }}>{!team.members.length && <Button kind="quiet" icon={Trash2} onClick={() => setRemoving(team)}>{t('Delete')}</Button>}<Button kind="quiet" icon={Pencil} onClick={() => setDialog(team)}>{t('Edit')}</Button></div></td></tr>)}</tbody></table>
      {rest.length > 0 && <p className="panel-note">{t('Not in a team: {names}', { names: rest.map((person: Row) => person.name).join(', ') })}</p>}
      {dialog && <TeamDialog team={dialog === true ? undefined : dialog} people={data.people} onClose={() => setDialog(null)} />}
      {removing && <FormDialog danger title={t('Delete this team?')} submit={t('Delete team')} onClose={() => setRemoving(null)} onSubmit={() => send('DELETE', `/teams/${removing.id}`)}><p>{t('{name} has no people, so nobody loses anything', { name: t(removing.name) })}</p></FormDialog>}
    </Panel>
  );
}
function Activity() {
  const [q, setQ] = useState('');
  const { data, error } = useApi(`/activity${params({ q: useDebounced(q) })}`);
  const list = usePages<Row>(data?.rows ?? [], q);
  return <><div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Person or action')} /></div>{!data ? <Loading error={error} /> : <Panel>{data.rows.length ? <ul className="rows">{list.shown.map((row) => <li key={row.id}><div>{row.link ? <Link to={row.link}>{row.summary}</Link> : row.summary}<span className="sub">{row.user_name}</span></div><span className="side muted small">{formatTime(row.created_at, lang())}</span></li>)}</ul> : <Empty>{t('Nothing found')}</Empty>}{list.pager}</Panel>}</>;
}
function Backup() {
  return (
    <Panel title={t('Backup')}><div className="panel-body stack"><p>{t('The server keeps one copy per day for 30 days in its data/backups folder. Download a copy each week and keep it away from this computer.')}</p>
      <div><Button kind="primary" icon={Database} onClick={() => location.assign('/api/backup')}>{t('Download backup')}</Button></div><p className="muted">{t('The file holds all customer and payment records. Store it somewhere private.')}</p></div></Panel>
  );
}
function Account() {
  const [form, setForm] = useState({ current: '', password: '' });
  const fields = useRef<HTMLDivElement>(null);
  const { user, demo } = session();
  return (
    <Panel title={user!.name}><div ref={fields} className="panel-body stack" style={{ maxWidth: 420 }}><p className="muted">{user!.username} · {t(ROLES[user!.role])}</p>
      {demo ? <p>{t('Passwords are switched off in the sample system')}</p> : <><Field label={t('Current password')}><PasswordInput required autoComplete="current-password" value={form.current} onChange={(event) => setForm({ ...form, current: event.target.value })} /></Field>
        <Field label={t('New password')} hint={t('At least 8 characters')}><PasswordInput required minLength={8} autoComplete="new-password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} /></Field>
        <div><ActionButton kind="primary" run={async () => { if (!checkFields(fields.current)) return; await send('POST', '/password', form); setForm({ current: '', password: '' }); toast(t('Password changed')); }}>{t('Change password')}</ActionButton></div></>}</div></Panel>
  );
}
