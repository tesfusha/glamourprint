# Glamour ERP

Customers, proforma invoices, work progress, purchases, suppliers, stock and payments for Glamour Design & Print. It runs on one computer in the office, in English and Amharic, and opens in any browser or phone on the same network.

## Start it

You need [Node.js](https://nodejs.org) 24 or newer. There is no database to install.

```powershell
npm install
npm run build
npm start
```

Open http://localhost:4300. The first page creates the owner account. The Today page then lists what is left to set up.

To look around with invented records first, run `npm run demo`. The demo has its own file, `data/demo.db`, and starts fresh every time. It never touches the real records.

### Use it from other computers and phones

```powershell
npm run start:office
```

The window prints the address to open on the other devices. Windows may ask whether to allow Node.js through the firewall: allow **private** networks only. If the first owner account is created from another device, it asks for the setup code printed in that window.

The office connection is plain HTTP, so use it only on a network you trust. Do not open the port to the internet. For access from outside, put the server behind a VPN or an HTTPS proxy.

## Before the first real proforma

These are blank because only the owner knows them:

1. **Settings, Company:** TIN, VAT registration number, registered name and bank accounts. Phone, email and address came from the website, so check them. Set VAT to 0 if the company does not charge it.
2. **Settings, Price list:** the services from the website are there without prices.
3. **Buying & stock, Suppliers:** the shops and importers you buy from, one by one or from a CSV file.
4. **Buying & stock, Stock:** the materials you have, the same way. Choose the usual supplier of each.
5. **Sales, Customers:** the same, one by one or by import.
6. **Settings, Staff:** one account per person.

Upload the logo in Settings too. Until then it loads from the website and needs an internet connection.

## The menu

Pages are grouped as Sales, Buying & stock, Finance and Settings. One group is open at a time, and **Collapse all** closes it. The button beside the logo shrinks the menu to icons. The Stock and Price list tables also open and close by category. Each browser remembers its own choices.

## Filling in forms

- Fields marked * are needed. A problem shows under its own field and goes away once it is fixed.
- Customer, supplier, job, material and service boxes list the first matches when clicked. Type to narrow them down, then press Enter.
- Every date is repeated in words and in the Ethiopian calendar, because browsers write dates in different orders.
- Leaving a form with unsaved work asks first.

## How work moves through it

1. **Proforma.** Pick the customer and add the work. Banners and stickers are priced by area: width × height × copies. Print it or save it as a PDF. The WhatsApp button opens a ready message, and you attach the PDF yourself.
2. **Accepted.** Accepting a proforma opens a job with the same items and prices.
3. **Job.** It moves through Design, Client approval, Printing, Finishing, Ready and Delivered. Drag the card or press its arrow. The job ticket prints without prices.
4. **Stock.** Record the material used on the job. Stock goes down and the owner sees what is left after material.
5. **Payment.** Record the advance and the balance. Each payment gets a numbered voucher. Handing over unpaid work asks first.

The payment voucher and the proforma are not fiscal receipts. Keep issuing those from the fiscal machine.

## How buying works

1. **Purchase.** Choose the supplier and add products. **Order low stock** fills in what is at or below its reorder level and not already on order. New suppliers and products can be added on the same page.
2. **Send it.** Print the purchase order or send it by WhatsApp.
3. **Receive.** Enter what arrived. Stock goes up by that amount and the rest stays on order. Late deliveries show on Today.
4. **Pay.** Pay all or part. The payment appears in Expenses by itself, so do not enter it there again.

For a purchase at the counter, tick "The goods are here" and "Paid in full" to do all of it at once.

Stock cost is the average purchase price. It leaves out VAT when the company charges VAT, and includes it when the company's VAT rate is 0. Damaged goods, or a wrong price on goods already received, go through **Send back**.

## Who can do what

| | Owner | Front desk | Design & production | Finance |
|---|---|---|---|---|
| Customers and proformas | Edit | Edit | No | View |
| Jobs | Edit | Edit | Move, no prices or phone numbers | View |
| Stock | Everything | Use, receive | Use, receive | Receive, correct |
| Purchases and suppliers | Everything | View and receive, no prices | View and receive, no prices | Everything |
| Payments | Everything | Record | No | Record, void |
| Expenses, costs, reports | Yes | No | No | Yes |
| Prices, staff, settings, backup | Yes | No | No | No |

Payments and stock movements are never deleted. They are voided or corrected with a reason, and Settings, Activity shows who did it.

## Backup

The server saves one copy a day in `data/backups` and keeps 30. Those copies are on the same computer, so download one each week from Settings, Backup and keep it somewhere else.

To restore a copy:

1. Stop the server.
2. Move `glamour.db`, `glamour.db-wal` and `glamour.db-shm` out of the `data` folder. Some of these may not be there.
3. Copy the backup into `data` and name it `glamour.db`.
4. Start the server.

If the owner's password is lost, another owner account can set a new one under Settings, Staff. Give a second trusted person an owner account for this reason.

## For developers

Express 5 and SQLite (`node:sqlite`) on the server, React 19 and Vite in the browser, TypeScript throughout. Node runs the server's TypeScript directly.

| Command | What it does |
|---|---|
| `npm run dev` | Real data, with live reload |
| `npm test` | Money and date rules, the whole API, translations |
| `npm run check` | Type check |

- `shared/domain.ts`: roles, stages, totals, VAT, dates and number words, used by both sides
- `server/api/`: one file per area. The server recalculates every total and checks every permission
- `src/pages/`: one file per area. `src/am.ts` holds the Amharic text
- `src/ui.tsx`: every form control. Use `Choice` for up to about six answers and `Select` for longer lists. Wrap a control in `Field` to get its label, hint and problem text
- `src/styles.css`: spacing in steps of 4px, and one gold action per screen. The five stage colours are only for job stages
- `PORT`, `HOST` and `DATA_DIR` change the port, address and data folder

Money is stored as whole santim, never as decimals.
