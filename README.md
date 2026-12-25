# Glamour ERP

Opportunities, proforma invoices, customers, work progress, purchases, suppliers, stock and payments for Glamour Design & Print. It runs on one computer in the office, in English and Amharic, and opens in any browser or phone on the same network.

## Start it

You need [Node.js](https://nodejs.org) 24 or newer. There is no database to install.

```powershell
npm install
npm run build
npm start
```

Open http://localhost:4300. The first page creates the admin account. The Today page then lists what is left to set up.

To look around with invented records first, run `npm run demo`. The demo has its own file, `data/demo.db`, and starts fresh every time. It never touches the real records.

To put that demo online for staff to practise, use `render.yaml`: on Render choose New, then Blueprint, then this repository. The free plan restarts often, and each restart starts the samples afresh, so real records never belong there. A static host such as Netlify cannot run it, because the system needs its own server.

### Use it from other computers and phones

```powershell
npm run start:office
```

The window prints the address to open on the other devices. Windows may ask whether to allow Node.js through the firewall: allow **private** networks only. If the first admin account is created from another device, it asks for the setup code printed in that window.

The office connection is plain HTTP, so use it only on a network you trust. Do not open the port to the internet. For access from outside, put the server behind a VPN or an HTTPS proxy.

## Practise first

Everybody has a **Practise** button on Today and in the menu. It opens a room with invented records for that person, and a pointer shows what to press, one step at a time, for each part of their work. The admin can practise anyone's work.

A pink bar on top and a pink frame say that it is not real, and its papers carry the word PRACTICE. A room has its own database in memory: nothing in it reaches the real records or other people. It belongs to one browser tab, starts fresh each time, and closes after two hours without use or when the system restarts.

## Before the first real proforma

These are blank because only the company knows them:

1. **Settings, Company:** TIN, VAT registration number, registered name and bank accounts. Phone, email and address came from the website, so check them. Set VAT to 0 if the company does not charge it.
2. **Settings, Price list:** the print catalog is there without prices: 110 products in 13 categories, and the design services from the website. For the 14 common products, such as business cards and flyers, enter the price of one piece and what each choice adds (300 gsm, two sides, lamination). Enter 0 when a choice costs nothing extra. While a price is missing, the sales manager sets the price. In **Material recipe**, link each paper to the material in Stock and check the sheet size, because the numbers count A4 sheets (A3 for posters).
3. **Buying & stock, Suppliers:** the shops and importers you buy from, one by one or from a CSV file.
4. **Buying & stock, Stock:** the materials you have, the same way. Choose the usual supplier of each. Their cost becomes the first resource price.
5. **Sales, Customers:** the same, one by one or by import.
6. **Settings, Staff:** one account per person, with a role and a team.

Upload the logo in Settings too. Until then it loads from the website and needs an internet connection.

## The menu

Pages are grouped as Sales, Buying & stock, Finance and Settings. One group is open at a time, and **Collapse all** closes it. The button beside the logo shrinks the menu to icons. The Stock and Price list tables also open and close by category. Each browser remembers its own choices.

The sun and moon at the bottom of the menu switch between light and dark. Each browser remembers its own choice, and papers always print on white.

## Filling in forms

- Papers are found by their weight: “250” finds every 250 gsm paper in the stock, and every product that can be made on one, with that paper chosen already. Amharic and small spelling mistakes work too (`shared/search.ts`).
- Notes and mentions are one box. **Save** keeps the note for its writer only; it is then read once more, somebody is chosen, and it is sent. A price works the same way: **Save the price**, read it, **Send to** the person who asked.
- Side lists show three rows and **View more**. Long lists come ten at a time, with page numbers.
- Fields marked * are needed. A problem shows under its own field and goes away once it is fixed.
- A customer who is not in the list yet can be typed straight into an opportunity, proforma or job. Their details open below the name and are saved in Customers together with the form. A phone number already in use is pointed out first.
- Customer, supplier, job, material and service boxes list the first matches when clicked. Type to narrow them down, then press Enter.
- Every date is repeated in words and in the Ethiopian calendar, because browsers write dates in different orders.
- Leaving a form with unsaved work asks first.

## How work moves through it

An **opportunity** is what a customer asked for, before there is a price. A **proforma** is the written price given to the customer. Everybody starts from an opportunity, because the price is approved there; there is no page for a proforma on its own. The call and the sent offer are written down with the customer by themselves, and a sent proforma gets a follow-up two days later.

**Today** opens with what waits for that person, five at a time. Urgent work is first, then what is due or late. Work is urgent when the opportunity or job is marked **Urgent**, or when a colleague names somebody with @ in a note and ticks **Urgent**.

1. **Opportunity.** Sales types what the customer wants, in English or Amharic, and picks the product: “book” lists the books. Each product then asks its own questions, such as size, pages, paper, lamination and binding, and sales taps the answers. “Not decided yet” is an answer too, but the manager cannot set a price until the customer has decided. Sales sets no price. For common products they see a calculated price, marked as not approved. The sales manager is notified, adds up the paper, mugs and other costs, and sets the price. Sales is notified and turns it into a proforma with one click.
2. **Proforma.** Pick the customer and add the work. Banners and stickers are priced by area: width × height × copies. The page shows a summary; **View the paper** opens the paper, and **Download PDF** and **Print** work without opening it. The WhatsApp button opens a ready message, and you attach the PDF yourself. Every price from sales needs the sales manager's approval before it can be printed, sent or accepted, also one from the price list. A change to the work, the price, the discount or VAT asks again. An expired proforma needs a new date, and approval, before it can be accepted.
3. **Accepted.** Accepting a proforma opens a job with the same items and prices.
4. **Job.** It moves through Design, Client approval, Printing, Finishing, Ready and Delivered. Work with the board, or with the list, where each line has the colour of its stage. Drag the card or press its arrow. Work starts after the advance payment; Settings, Company decides whether that is for every job or only for designs by GP. Printing starts after somebody confirms that the customer approved. The job ticket prints without prices. When the design is made here, the designer presses **Design finished** and adds the file (up to 50 MB) or a link; sales is told and shows it to the customer. Sales then says how the customer approved it, or presses **Customer wants changes** and writes what to change, and the next design has to be a new one. Moving a job back always asks why.
5. **Stock.** Record the material used on the job. This opens when the job reaches Printing, for production and the stock keeper; sales can neither tick material nor say that work is printed or finished. Stock goes down and the admin sees what is left after material. When the plan names something that is not in the stock list, ticking it asks which material was really given. The stock keeper is reminded until it is written down, also for a week after delivery. Every paper that sales can choose is in the stock list from the start, at zero until some is received. For products where the number of pieces on a sheet is not known, the job names the paper and asks for the amount when it is given; fill in the recipe in Settings, Price list, to have it worked out. Material outside the plan needs a note about what it was for, and the job shows what was taken, how much, why, by whom and when. An order says at once when the stock is not enough, out, or missing from the stock list: while sales type it, when the price is set, and on the job. What other open jobs still have to take counts as gone. It only warns; the order can still be saved. For a reprint, or more than was planned, production presses **Reprint or extra** and gives the reason. In Settings the admin chooses whether the manager or finance approves it first, or it is taken at once and they are told.
6. **Payment.** Record the advance and the balance. Each payment gets a numbered voucher. A payment recorded by sales waits until finance presses **It arrived**, and only confirmed money lets work start or a job be handed over. Handing over unpaid work asks first. Only the sales manager or the admin can hand over unpaid work, with a reason. What is still owed is then credit: they write the day the customer pays, and the day finance follows up if that is another day. Finance finds it on Today on the follow-up day, presses **Follow up the payment**, and writes what the customer said and when to ask next. Only the sales manager or the admin can move the payment day, and the one who gave the credit is told on Today when it has passed. Sales asks them from the same button, and the answer comes back with a reason too.

A job that sales open directly, as for a walk-in customer, waits for the sales manager's approval too. Until then it does not move and no payment is taken.

The payment voucher and the proforma are not fiscal receipts. Keep issuing those from the fiscal machine.

## How buying works

1. **Purchase.** Choose the supplier and add products. **Order low stock** fills in what is at or below its reorder level and not already on order. New suppliers and products can be added on the same page.
2. **Approval.** Finance or the admin approves it or sends it back with a reason. Finance cannot approve its own purchase; the admin does that. Until then nothing can be received or paid. A bigger order, another supplier or a new product needs approval again.
3. **Send it.** Print the purchase order or send it by WhatsApp.
4. **Receive.** Enter what arrived. Stock goes up by that amount and the rest stays on order. Late deliveries show on Today.
5. **Pay.** Pay all or part. The payment appears in Expenses by itself, so do not enter it there again.

For a purchase at the counter, the admin can tick "The goods are here" and "Paid in full" to do all of it at once.

Stock cost is the average purchase price. It leaves out VAT when the company charges VAT, and includes it when the company's VAT rate is 0. Damaged goods, or a wrong price on goods already received, go through **Send back**.

Every purchase and expense says whether it was bought with a VAT receipt. **Purchases** lists the ones whose receipt number is still missing, and **Reports** shows the VAT paid beside the VAT on sales.

## Closing the day

Finance opens **Finance, Day closing** every evening, counts the cash, reads the bank and wallet statements, and types what is there. A difference needs a reason. The next day starts with the cash that was left. Something written down late, or voided after closing, is counted in the next closing. Only the last closed day can be opened again. The list adds the days up by week.

**Daily report** shows one day: money in and out, new and delivered jobs, stages, purchases with and without VAT, material used and reprints.

## Counting the stock

**Stock counts** reminds the stock keeper on the first Monday of each month, from 09:00 to 11:00 (3 to 5 o'clock on an Ethiopian clock). The day, the hours and every week instead are chosen in Settings, Company. From the first hour until the count is sent, no page shows the keeper the stock numbers. The keeper writes what is good and what is damaged, without seeing what the system expects. The sales manager or the admin sees the difference and its cost, then accepts it or asks for another count. Finance can look. Between counts, **Today** reminds the keeper to write down the material given to jobs in printing, so stock goes down the same day. The stock changes only when it is accepted, and nobody accepts their own count except the admin.

## Resource prices

**Buying & stock, Resource prices** holds what each material costs today. The admin can change many at once and note why. Every change stays in the material's price history. The sales manager calculates with these prices, and prices already set on an opportunity stay as they were. The last price paid to a supplier is shown beside each one, and never replaces it by itself.

## Notes, mentions and notifications

Jobs, opportunities, proformas, customers and purchases have notes. Type @ and a name to tell a colleague, or a team name to tell everyone in it.

The bell shows what is new. **For you** has mentions, approvals and work assigned to you. **By section** has the changes your team follows: Sales, Jobs, Stock, Purchases and Finance. In **Settings, Teams** the admin adds teams, chooses their sections and moves people between them. Nobody is notified about something their role may not see. Notifications are removed after 90 days.

They appear inside the app. Nothing is sent by email, SMS or Telegram.

## Telegram

Sales, the sales manager and the admin read and answer the customers' Telegram chats under Sales, Telegram.

- A proforma goes out as a PDF with “Send on Telegram”, and is then marked as sent. It only goes to the customer it was made for, and only after the price is approved.
- When a customer gets no answer for 30 minutes, sales is reminded. After an hour the sales manager is told too. Nobody is reminded at night or on Sunday. The admin changes the minutes in Settings, Company.
- The demo and the practice have sample chats and an invented customer who answers. They never connect to Telegram.
- To connect the real account, the admin gets an API ID and hash from my.telegram.org, then opens Settings, Telegram. Use the company's own number: everybody in sales reads its chats. Broadcast channels, bots and Telegram's own messages (which carry sign-in codes) are left out.
- The server has to run all the time to hear new messages. A server that sleeps does not work for this.
- Texts are kept in the database, files stay on Telegram. The key that opens the account's session is `data/telegram.key`. It is not in the backup, so after moving to another computer without it the account has to be connected again.
- Telegram blocks accounts that write to many strangers, so at most 20 new conversations a day can be started.

## Who can do what

| | Admin | Sales manager | Sales & front desk | Designer | Printing & production | Stock keeper | Finance |
|---|---|---|---|---|---|---|---|
| Opportunities | Everything | Edit, set the price | Edit, no costs | No | No | No | No |
| Customers and proformas | Everything | Edit, approve prices | Edit | No | No | No | View |
| Jobs | Edit, approve prices | Edit, approve prices | Edit, send to printing, hand over | Add and finish the design, no prices or phone numbers | Move, no prices or phone numbers | View, no prices | View |
| Stock | Everything | Use, receive | See what is left | No | Use | Use, receive | Receive, correct |
| Stock counts | Count, accept | Accept | No | No | No | Count | Count, view |
| Reprints and extra material | Approve | Approve | No | No | Ask | No | Approve |
| Purchases and suppliers | Everything, approve | Ask for a purchase | No | No | No | View and receive, no prices | Ask, approve others', pay |
| Resource prices | Change | View | No | No | No | No | View |
| Payments | Everything | Record, on the job | Record, on the job | No | No | No | Record, confirm, void |
| Unpaid jobs, all payments | Yes | No | No | No | No | No | Yes |
| Day closing, daily report | Yes | No | No | No | No | No | Yes |
| Expenses and reports | Yes | No | No | No | No | No | Yes |
| Price list, staff, teams, settings, backup | Yes | No | No | No | No | No | No |

Payments and stock movements are never deleted. They are voided or corrected with a reason. **Settings, Activity** shows the admin who did what and when, and the database refuses to change or delete it. A proforma whose prices are not approved has DRAFT across the page.

## Backup

The server saves one copy a day in `data/backups` and keeps 30. Those copies are on the same computer, so download one each week from Settings, Backup and keep it somewhere else. When a new version changes the database, it first saves a copy named `before-version-…` in the same folder.

Uploaded designs are kept as files in `data/designs`, not in the database, so the daily copy and the downloaded backup do not hold them. Copy that folder too.

To restore a copy:

1. Stop the server.
2. Move `glamour.db`, `glamour.db-wal` and `glamour.db-shm` out of the `data` folder. Some of these may not be there.
3. Copy the backup into `data` and name it `glamour.db`.
4. Start the server.

If the admin's password is lost, another admin account can set a new one under Settings, Staff. Give a second trusted person an admin account for this reason.

## For developers

Express 5 and SQLite (`node:sqlite`) on the server, React 19 and Vite in the browser, TypeScript throughout. Node runs the server's TypeScript directly.

The look is [BoardUI](https://github.com/BoardUI/boardui) (MIT) on Tailwind CSS 4. Its files are in `src/boardui`, unchanged. `src/styles.css` starts with the company gold that replaces BoardUI's blue, then styles the ERP's own forms, tables and printed papers with BoardUI's colours and sizes. Icons are Remix Icon, listed in `src/icons.ts`.

| Command | What it does |
|---|---|
| `npm run dev` | Real data, with live reload |
| `npm test` | Money and date rules, the whole API, translations |
| `npm run check` | Type check |

- `shared/domain.ts`: roles, stages, totals, VAT, dates and number words, used by both sides
- `server/catalog.json` and `server/catalog.ts`: the print catalog. It fills the price list once, when the database is upgraded; after that, change products in Settings, Price list
- `server/notify.ts`: who hears about a change. The sentences are in `NOTICES` in `shared/domain.ts`
- `server/api/`: one file per area. The server recalculates every total and checks every permission
- `server/practice.ts`: the practice rooms. Each is `createApp` with its own in-memory sample database; the browser sends the room's token in `X-Practice`
- `src/lessons.tsx`: the exercises of each person. A step finds its target by the English label on the screen, so change it here too when a button is renamed. `src/practice.tsx` is the guide itself
- `src/pages/`: one file per area. `src/am.ts` holds the Amharic text
- `src/ui.tsx`: every form control. Use `Choice` for up to about six answers and `Select` for longer lists. Wrap a control in `Field` to get its label, hint and problem text
- `src/styles.css`: spacing in steps of 4px, and one gold action per screen. The five stage colours are only for job stages
- `PORT`, `HOST` and `DATA_DIR` change the port, address and data folder

Money is stored as whole santim, never as decimals.
