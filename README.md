# tally-connector-dashboard

A business dashboard that works both ways with **TallyPrime**: it reads live data from it, and what you create in the dashboard (invoices, receipts, ledgers, stock items, journals ...) is written back into the company. It shows receivables, payables, cash and bank, the net working position, alerts and the day's priorities, and it updates in the browser as the books change.

```
┌──────────────┐  XML over HTTP   ┌──────────────────┐   REST + SSE    ┌──────────────────┐
│  TallyPrime  │ ◄──────────────► │  Connector API   │ ◄─────────────► │ React dashboard  │
│ (or mock)    │   every 60 s     │  server/  :4000  │  /api, /events  │ client/  :5173   │
│ :9000        │                  │  + Postgres      │                 │ (Vite dev proxy) │
└──────────────┘                  └──────────────────┘                 └──────────────────┘
```

- **mock-tally/** (port 9000) is a mock TallyPrime server. It uses Tally's real XML-over-HTTP protocol, so the same connector code also works against a real TallyPrime. Its demo books are deterministic. It also accepts imports (vouchers and masters), checks them like TallyPrime does and keeps them, so what the dashboard sends can be read back.
- **server/** (port 4000) is the connector API. It polls Tally, computes the dashboard metrics and pushes changes to browsers with Server-Sent Events. The app's own data is stored in **PostgreSQL**.
- **client/** (port 5173) is the React 18 + Vite dashboard. It uses plain CSS, lucide-react icons and the Archivo font.

Requires **Node.js 18.17+**.

## Run the demo

```bash
npm install
npm run dev
```

Open http://localhost:5173 and sign in (see [Sign-in and clients](#sign-in-and-clients)): the first start creates the username `admin` and leaves its password in `data/admin-login.txt`. `npm run dev` starts a development Postgres (see [Database](#database-postgres)), the mock TallyPrime, the WhatsApp simulator (see [WhatsApp](#whatsapp-and-delivery-ticks)), the API (with `node --watch`) and Vite together. The demo books show:

| Figure | Value |
| --- | --- |
| Receivables | ₹8.65 Cr (all overdue, all more than 45 days) |
| Payables | ₹4.31 Cr (about 96% overdue) |
| Net working position | ₹4.34 Cr |
| Cash & bank | ₹2.12 Cr |
| Follow-ups pending / reminders sent this month | 146 / 237 |
| Average collection days (amount-weighted) | 99 |

### Screens

- **Dashboard:** it opens with the money position: what is owed to you, what you owe and what is in cash and bank, as three isometric stacks of note bundles. Every bundle is the same amount (shown under the picture), so the heights compare, and the colour says how late the money is. Each stack opens its page. Below are today's to-do list and what needs attention, followed by:
  - **Cashflow intelligence** (receivables, payables, inventory, cash & bank, net position) is shown only to someone who does not get the money position at the top, because those figures are already in it.
  - **Receivables command center:** total receivable, average collection days, oldest overdue; a 12-month outstanding chart, the ageing summary (15- or 30-day buckets), average collection days by month, sales vs collections by month, top customers by sales this month, and a written collection insight with a link to the follow-ups.
  - **Payables command center:** total payable, cash required this week, vendor concentration (top 5 suppliers' share), purchases vs payments by month, and the due timeline (overdue, this week, this month, later).
  - **Cashflow analytics:** receivables vs payables at each month end, net position, largest month-over-month change, year-over-year comparison and a written insight.

  Month-end receivables and payables are reconstructed from today's open bills and the voucher history (sales and receipts since that month end, likewise purchases and payments). The written insights are generated from rules over the same numbers, not by an AI model. Every chart has a hover tooltip and a hidden data table for screen readers.
- **Collection Center (Collections Command Center):** customer-wise dues with overdue amount, last payment, oldest due invoice, next follow-up with promise to pay, call/WhatsApp/email actions and a CRM stage. It has filters (account manager, Tally group, CRM stage, amount, follow-up, date basis), sorting, pagination, bulk reminders and an **Export** menu: **Excel** (.xlsx) and **PDF** (a print-ready page; choose "Save as PDF") of every customer in the current view, with a **Group-wise** switch that lists them under their Tally group with a total per group and a grand total. The Ageing Summary, CRM board and Actions (follow-ups) tabs use the same data.
  The **⋯ menu** on each row has four items:
  - **SMS** opens *Send on SMS* with a payment-reminder message.
  - **Set auto-reminder** opens the customer's *Contacts and reminder settings* (see Sales → Invoices). *Advanced settings* opens a full settings screen (see below) where auto-reminders are turned on and scheduled.
  - **Add task** opens a form showing the customer's total outstanding, overdue amount and ageing. Enter an optional promise-to-pay amount, a date and the task details. The task then appears as the customer's next follow-up and in the Actions tab.
  - **History** opens *Communication history*: every message sent and call logged for the customer, with tabs for All, Email, WhatsApp, SMS and Calls, 20 rows per page. The demo seed includes older history so there is something to browse; only reminders sent this month count towards the dashboard total.
- **Top bar (every screen):** the company selector, a **Synced** pill (click to sync now), **Set Contact Details** with a **Missing contact details** alert, and the account menu. Set Contact Details lists the customers with no saved email or phone number; pick one to open their contact settings. Manage Subscription and Log Out are visual only and show a notice, because the demo has no subscription or sign-in backend. Auto-reminders for all customers are switched from the Collection Center.
- **Sales → Invoices:** every sales invoice from the last 12 months plus any older unpaid bill. Shows balance due and an Overdue/Due/Paid status. You can filter by debtor, invoice date, due date, Tally group or status (the two date filters open a two-month calendar over the field: click a start date, then an end date; or type `YYYY-MM-DD` in its top row and press Enter; arrow keys move between days), send invoices in bulk, and export them. **Export** opens a menu: **Excel** (a real .xlsx file) and **PDF** (a print-ready page; choose "Save as PDF" in the print window) both take the invoices you ticked, or the whole current view when none are ticked, and **Export all invoices** takes every invoice whatever the filters. In each row:
  - The **status box** (Overdue/Due/Paid) opens the **invoice viewer**. It lists the invoices in the current view on the left and shows the selected one as a printable TallyPrime-style Tax Invoice on the right. Stock lines, HSN codes and taxes are fetched from Tally when you open it. The link `#/sales/invoices?view=<invoice no.>` opens the viewer directly.
  - **WhatsApp** opens *Send on WhatsApp*: choose one saved number, edit the prefilled message (it includes a link to the viewer), and send. The PDF chip opens the invoice.
  - **Mail** opens the customer's *Contacts and reminder settings*: add, edit, delete or set the primary email, phone and WhatsApp numbers, and set auto-reminder interval, payment term and account manager.
  - **SMS** opens *Send on SMS*: tick one or more saved numbers. The counter shows characters and SMS parts.
  - **Paid in instalments:** a customer can pay one invoice in as many parts as they like (for example ₹1,00,000 paid in three goes). Nothing is stored separately: each part is a receipt in TallyPrime that settles the invoice (an *Agst Ref* allocation), and the dashboard reads them back, so payments entered directly in TallyPrime show up too. The balance cell shows what is still due with a note such as "paid 80,000 in 3 payments" (and "X waiting for TallyPrime" for a receipt saved here that TallyPrime has not accepted yet). The invoice viewer lists every payment (date, receipt number, mode, amount) with the total received and **Balance due as on <date>**, or **Paid in full**, and prints that way. **Record payment** in the viewer opens the receipt form with the customer and invoice filled in and the amount set to what is left; type a smaller amount for a part payment. That receipt is saved as a regular entry so it changes the balance (a receipt saved with *Send as Regular Entry* off is an optional voucher in TallyPrime and does not count). Paid and Balance due are also columns in the Excel and PDF exports. A payment dated before the 12-month window is not itemised: it appears as one **Received earlier** line.
  - Every copy of an invoice that goes to the customer carries the same history: the printed viewer, and, for invoices made in the dashboard (Create Entries → Invoice), the print window, the PDF behind **Share** and the WhatsApp text ("Received so far" and "Balance due"). The Created Invoice list has a **Balance due** column with the same note. The PDF lists up to 38 payments and folds older ones into *Received earlier*.

  Messages go only to saved contacts. Use the *contact settings* link to add one, then return to the message.
- **Sales → Ledgers:** one row per customer with email, work phone, receivables and account manager, sorted by what they owe. Search by company name, or use **Export → Excel** to download the companies in the current list as an .xlsx file. **WhatsApp Ledger** opens the send dialog to share a ledger statement on WhatsApp with a saved contact (recorded in the communication log; with no saved WhatsApp number it points to the contact settings). **Set Autoreminder** opens the customer's contact and reminder settings. Clicking a company name shows its invoices.
- **Sales → Receipts:** payments received, with the invoices each one settled and the payment mode. The WhatsApp, mail and SMS icons open the same pop-ups as on Invoices, prefilled with a payment acknowledgement. You can also export the list.
- **Purchases** (what you owe, read from TallyPrime):
  - **Payables:** total payables, what was paid, and what is overdue; the cash-flow chart (receivables vs payables at each month end, past 3, 6 or 12 months, the same numbers as on the Dashboard) with the net position; the payables timeline (overdue, due this week, due later this month, not overdue); and below that every supplier with its open bills, overdue amount and oldest due date (click one to see its bills).
  - **Bills:** every purchase bill of the last 12 months (plus older ones still open) with its payment number(s), due date, amount, balance and status (Paid, Overdue by N days, Due in N days). Tabs All / Pending / Paid with counts, search, bill-date range, and **PDF** and **Excel** export of what is shown. When a supplier is also a customer, a banner points out that what you owe them could be set off against what they owe you.
  - **Payment Done:** payment vouchers with the bills each one settled (date range defaults to the last 12 months, search by vendor or payment number, Share, Excel). *Pay from Dashboard* is an empty tab: paying suppliers from the dashboard is not built.
  - **Debit Notes:** debit-note vouchers with total, balance, status (Closed when it is fully adjusted against bills, Open otherwise) and Tally's reference number.
  The demo books include 12 paid purchase bills (each settled by one of the 12 payments) and two debit notes (one open, one closed), so these pages are not empty. They are in `mock-tally/data.js`; restart `npm run dev` to pick them up.
- **Stock Items:** one row per stock item with what was sold (quantity, value before tax, average sales price, last sale date) and what is in stock now (quantity, value, average cost price, which is Tally's closing rate). The sold figures count the sales vouchers of the last 12 months, or only the period picked in the date range. Search by name; filter by inventory (in stock, out of stock, negative, not sold in the period), by group and by category; sort any column; *Export Excel*. *Add Stock Item* opens the Create Entries form: an item added there is sent to TallyPrime as a stock item and then comes back in the table with the rest. Until TallyPrime has it, its row has a **Not synced** (or **Refused**) tag and opens again when you click it. The sales figures come from a second, optional request to Tally; if Tally refuses it the sold columns show a dash.
- **Cash & Bank:** every cash and bank account with its balance, grouped under Bank Accounts, Cash-in-Hand and Bank OD A/c, with the total at the top (the same figure as the dashboard card) and an Excel export. A minus sign means an overdraft. Money held in a sub-group of those three shows as one "Other (in a sub-group)" line, so the page always adds up to the card. If a TallyPrime will not list the individual accounts, only the group totals are shown. It needs the *Cash & Bank Balance* permission (`GET /api/cash-bank` answers 403 without it), and the menu entry is hidden for users without it.
- **Banking To Tally:** an inbox for bank statements, in the same style as the Purchase Bills inbox. *Upload Excel* (and the *Upload Statement* button) take .xls, .xlsx or .csv files by drag and drop or browse; each is read into its transactions. A statement is **To review**; *Review* opens every transaction with a suggested ledger, and *Approve & post* sends the lines to TallyPrime as Receipt, Payment and Contra vouchers (see [Writing to TallyPrime](#writing-to-tallyprime)). A statement is **Posted** when all its lines are, **Approved** while TallyPrime could not be reached, and **Error** while it refused some. The *WhatsApp forward* card is shown as not connected (it needs a WhatsApp Business number) and *Email inbox* says Coming Soon. The demo has six sample statements with ten transactions each.
- **Create Entries** (14 pages: Invoice, Sales Order, Ledger, Purchase Bills, Purchase Order, Debit Note, Credit Note, Delivery Note, Receipt Note, Stock Item, Contra Entry, Stock Journal, Receipts, Journals). Each lists the entries made *in the dashboard* and has a "Create ..." button that opens a form for that kind (customer or vendor suggested from TallyPrime, open invoices to tick on a receipt, stock groups, and so on). Click a row to edit it; the dialog also deletes. Entries are saved in the dashboard's own database (table `entries`) **and sent to TallyPrime when they are saved**, so they change the books: see [Writing to TallyPrime](#writing-to-tallyprime). Details worth knowing:
  - *Invoice* is the "Created Invoice" tab, which also appears on Sales → Invoices; *Share* opens WhatsApp with the details typed in (you pick the chat) or copies them; *Create E-Invoice* needs a GST portal login and only says so. The list shows the balance still due and the instalments paid (see *Paid in instalments* above).
  - *Purchase Bills* is an inbox: new bills are **To review**, *Approve* sends the bill to TallyPrime as a Purchase voucher: it moves to **Posted**, or to **Error** with TallyPrime's reason (or stays **Approved** if TallyPrime cannot be reached, and is sent later). The *Upload PDF / image* card takes files by drag and drop or browse, but only keeps each file's name as a note on a new bill (nothing is read or stored). The *WhatsApp forward* card is shown as not connected: it needs a WhatsApp Business number.
  - In demo mode (`DEMO_DATA` not `off`) a few sample entries are added once so the pages are not empty; they can be edited or deleted and stay deleted. With `DEMO_DATA=off` the pages start empty.
- **Menu sections that are not built yet:** PDCs (Received, Issued). They are in the menu and open a page that says "Not built yet" and what the section will do.
- There are no Campaign, Sell or Communication sections. Messages sent are still recorded (see `GET /api/reminders`) and each customer's history is in the Collection Center (**History**).

Sending a reminder, invoice or receipt only records it in the communication log (shown per customer under **History** in the Collection Center). Delivery through WhatsApp, email or SMS providers is listed under production next steps.

Follow-ups, the communication log, customer contacts and CRM stages, settings and daily totals are stored in Postgres (see [Database](#database-postgres)).

### Simulate a receipt and watch the dashboard update

This records a customer payment in the mock books. It settles the oldest bills first, adds the money to Bank Accounts and books a Receipt voucher dated today.

```bash
curl -X POST http://localhost:9000/__mock/receipt -H "Content-Type: application/json" -d "{\"amount\": 2500000, \"mode\": \"Cheque\"}"
```

Within one sync interval (one minute), or straight away if you click the **Synced** button in the top bar, the dashboard shows these changes without a page reload:

- Receivables drop to ₹8.40 Cr.
- Cash & bank rises to ₹2.37 Cr.
- The highlight changes to "Collections of ₹25.00 L so far this month".

To restore the original books:

```bash
curl -X POST http://localhost:9000/__mock/reset
```

`GET http://localhost:9000/__mock/state` shows the mock's current totals and how many vouchers, ledgers and stock items were imported, and `GET http://localhost:9000/__mock/imported` lists everything it was sent (vouchers with their ledger and stock lines, ledgers, stock items and the contact details set on ledgers).

The mock accepts what the dashboard sends (see [Writing to TallyPrime](#writing-to-tallyprime)) and keeps it in `data/mock-tally-state.json`, so restarting it does not make TallyPrime forget. `/__mock/reset` also clears the imports. The `/__mock/invoice` and `/__mock/receipt` helpers above change the books only until the next import rebuilds them.

### Production build

```bash
npm start   # builds client/dist, then Express serves the dashboard and the API on :4000
```

`npm start` does not start the mock. Run `npm run mock-tally` in a second terminal, or point `TALLY_URL` at a real TallyPrime.

## Database (Postgres)

TallyPrime holds the accounting books and is only ever read. Everything the app creates itself lives in PostgreSQL:

| Table | Holds |
| --- | --- |
| `follow_ups` | Tasks with due date, promise-to-pay amount and status |
| `reminders` | The communication log: every message sent and call logged, with recipients and text |
| `customers` | Contacts, account manager, CRM stage, payment term and auto-reminder schedule (type, interval or days) per customer |
| `settings` | App settings (auto-reminders for all customers) |
| `bank_lines`, `bank_rules` | The transactions read out of uploaded bank statements (date, narration, amount, the ledger chosen, and how posting went), and the payee -> ledger rules learned from posted lines |
| `entries` | What was entered on the Create Entries screens (kind, date, party, amount, status, and a `details` column for the fields of that kind). Each is sent to TallyPrime when saved; `tally_id`, `tally_error`, `tally_at` and `tally_tries` record how that went |
| `snapshots` | One row of totals per day, for month-over-month figures |
| `meta` | Schema version and the month the demo data was made for |

The API creates the tables itself on start-up (`CREATE TABLE IF NOT EXISTS`), so there are no migrations to run.

**Using the built-in development database (default).** With `DATABASE_URL` unset, `npm run dev` also starts `scripts/dev-db.js`, which serves PGlite (the Postgres engine compiled to WebAssembly) on `127.0.0.1:54329`. Nothing needs installing, and its files persist in `data/pgdata`. It is meant for trying the demo, not for production.

**Using a real Postgres server.** Create a database, then set `DATABASE_URL` in `.env`:

```bash
# for example with Docker
docker run -d --name tally-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=tally_dashboard -p 5432:5432 postgres:16

# .env
DATABASE_URL=postgres://postgres:postgres@localhost:5432/tally_dashboard
```

Add `?sslmode=require` for a hosted database that needs SSL. `npm run dev` then skips the development database. `npm start` never starts it, so set `DATABASE_URL` (or run `npm run db` in another terminal).

**Moving existing data.** The first time the API starts with an empty database, it imports `data/app-db.json` if that file exists (the old JSON store), otherwise it seeds the demo data. The JSON file is left untouched, so you can delete it afterwards. To re-import it, empty the database (or delete the `meta` rows) and restart the API.

**How it works.** The data is read into memory when the API starts and all reads are served from that copy, which keeps the dashboard maths fast. Every write goes to Postgres first and updates the copy only after Postgres accepted it. If Postgres is unreachable, writes fail with an error and nothing is half-saved, and the screens keep showing the data already loaded. The API is the only writer, so change data through it rather than editing rows by hand while it runs.

## Advanced settings (auto-reminders)

From the Collection Center, **⋯ → Set auto-reminder** opens the customer's contacts, and **Advanced settings** there opens this screen (Back returns without saving, **Save settings** stores it and returns to the contacts):

| Field | Meaning |
| --- | --- |
| Payment Terms | Days the customer has to pay after the invoice date (7 to 90) |
| Account Manager Name | Who looks after this customer |
| Automated Reminder | Turns the schedule below on or off |
| Type of Reminder | **Frequency Reminder:** every N days. **Datewise Reminder:** on specific days *after the invoice date*, so a customer with a 30-day term and reminder days 1, 20 and 25 is reminded **before** the payment is due. Days past the payment term are flagged as going out after the due date |
| Reminder days | Type a number and press Enter (or comma / space) to add a day; × removes it. 1 to 365, up to 12, no repeats |

### Automatic sending

The reminders are really sent. A scheduler in the API checks every 10 minutes and, once the server clock is past `AUTO_REMINDER_HOUR` (10:00 by default), sends what is due that day:

- **Datewise:** for each open invoice, a reminder goes out on invoice date + each reminder day. With a 30-day term and days 1, 20 and 25 the customer is reminded on days 1, 20 and 25, all **before** the due date. If several invoices have a reminder on the same day, one message lists them all, with each due date ("due 16-Dec-2026 (in 5 days)").
- **Frequency:** every N days while the customer has an overdue invoice (the first one goes out as soon as it is switched on).

Rules that keep it safe:

- A customer is only reminded after auto-reminders are **switched on in Advanced settings** (the day it is saved is recorded), or for everybody with *Set Auto-reminders for all* (which asks for confirmation). Nobody is reminded by default, and saving a customer's contacts never switches it on.
- Each reminder goes out **once**: it is logged as an *Auto* message, and that log stops a repeat. A day the server was off is not sent late, since a "before it is due" reminder sent after the due date would say the wrong thing.
- It sends on the WhatsApp API (real, or the demo simulator), to the customer's primary WhatsApp number, and the ticks follow like any message. **WhatsApp Web needs a person to press send, so in that mode nothing goes out by itself**; the screen says so. A send that WhatsApp refuses is logged as *Failed* with the reason and is not retried.
- `AUTO_REMINDERS=off` switches the sender off entirely.

**Upcoming reminders** on the Advanced settings screen lists the real dates as you edit the days: weekday and date, how many days away, the invoice and amount, and how each sits against the due date ("10 days before due (22 Dec)", or amber when it falls after). Dates already sent or passed are counted, not listed.

To try it with the demo books, add an invoice to the mock Tally and turn auto-reminders on for that customer (`POST /api/auto-reminders/run?dryRun=1` shows what would go out, add `&today=YYYY-MM-DD` for another day):

```bash
curl -X POST localhost:9000/__mock/invoice -H "Content-Type: application/json" \
  -d '{"party":"Khanna Furnishings","amount":500000,"daysAgo":24,"creditDays":30}'
curl -X POST localhost:9000/__mock/reset      # back to the original books
```

## WhatsApp and delivery ticks

After you send from a WhatsApp icon, the ticks appear right next to that icon (Ledgers, Invoices, Receipts and the Collection Center), and they change as WhatsApp reports, without reloading. Each customer's history shows them too.

| Mark | Meaning |
| --- | --- |
| ✓ **Delivered** | The message reached the customer's phone |
| ✓✓ **Read** (blue) | The customer opened it (only if they have read receipts on) |
| clock **Sent** | WhatsApp has the message; it has not reached the phone yet |
| ! **Failed** | WhatsApp could not deliver it; hover for the reason |

Each row shows the newest message sent from it: the ledger for that customer, that invoice, that receipt, or the payment reminder in the Collection Center.

When a message is delivered, read or fails, a notification also appears on whatever page is open.

**Only WhatsApp itself knows whether a message arrived.** It reports that to the *WhatsApp Business Cloud API*, not to WhatsApp Web. In the **Send on WhatsApp** pop-up, the number is editable (it starts as the customer's saved WhatsApp number, saved numbers are one click away, and a pasted `+91 98765 43210` is cleaned to 10 digits). A tick box offers to save a changed number as the customer's WhatsApp number. What **Send WhatsApp** does depends on the mode, because WhatsApp only reports delivered / read for messages sent through its API:

| Mode | When | What the button does |
| --- | --- | --- |
| `web` | Default, nothing configured | Opens WhatsApp Web with the number and message ready; you press send there (a web page cannot press it for you). **No ticks** are possible |
| `cloud` | `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` are set | The button **sends through the Cloud API** from your business number and **shows ticks** as WhatsApp reports them. A small *Open in WhatsApp Web instead* link is the alternative (no ticks) |
| `demo` | `WHATSAPP_MODE=demo` (this repo's local `.env` has it) | Same, but against the built-in simulator in `mock-whatsapp/`. **Nothing is sent to WhatsApp** and the ticks are simulated |

Messages opened in WhatsApp Web get no ticks. Each row shows a clock while a message is only sent, ✓ when delivered and a blue ✓✓ when read.

**Set up the real thing**

1. In [Meta for Developers](https://developers.facebook.com), create a Business app, add the WhatsApp product and note the **Phone number ID** and a **permanent access token**.
2. Set `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN` (any string you choose) and `WHATSAPP_APP_SECRET` (App settings > Basic) in `.env`.
3. Make the API reachable from the internet over HTTPS (a deployed server, or a tunnel such as ngrok while testing) and register `https://<your address>/api/whatsapp/webhook` under WhatsApp > Configuration > Webhook, with the same verify token. Subscribe to the **messages** field.

How it works: the API sends the message and saves the id WhatsApp returns. WhatsApp then calls the webhook with `sent`, `delivered`, `read` or `failed` for that id. Each call is checked against its `X-Hub-Signature-256` signature, so unsigned or forged calls get 401. A message only ever moves forward (receipts can arrive late or twice), and `failed` is ignored once a message was delivered. The status is stored on the log entry in Postgres (`wa_message_id`, `delivery_status`, `delivered_at`, `read_at`, `delivery_error`) and pushed to open browsers as a `whatsapp` server-sent event.

**Limits to know about**

- WhatsApp only allows free-form text to a customer who wrote to your number in the last 24 hours. A first message to a customer has to be an **approved template message**; until templates are added here, those sends fail with WhatsApp's reason shown in the toast.
- Only the single-message pop-ups (Ledgers, Invoices, Receipts, Collection Center) send through the API. The bulk buttons ("Send bulk reminders", send all invoices) still only log, so those rows have no ticks.
- Read ticks need the customer to have read receipts turned on. Without them a message stays at *Delivered*.
- The demo history (the seeded WhatsApp messages) has made-up delivery states, so the screens are not empty. They are marked `source = 'seed'` and are never applied to real messages.

**The simulator** (`mock-whatsapp/`, port 9100) answers the same call as Meta and then calls the webhook like WhatsApp does. The last digit of the number decides what happens: `0` fails, `1` or `2` is delivered but never read, anything else is delivered and then read a few seconds later. `MOCK_WHATSAPP_SPEED=0.2` makes it five times faster.

## Connect to a real TallyPrime

1. Open TallyPrime and load the company you want on the dashboard.
2. Switch on Tally's server. In **TallyPrime** (any release, 1.0 and later) press **F1 (Help) → Settings → Connectivity → Client/Server configuration**, set **TallyPrime acts as** to **Both** (or **Server**) and **Port** to **9000**, then save. In **Tally.ERP 9** it is **Gateway of Tally → F12 (Configure) → Advanced Configuration**, with **Tally.ERP 9 is acting as** = **Both** and **Port** = **9000**. (Press **F1 → About** to see the release.) Both speak the same XML-over-HTTP interface; the dashboard has only been tried against the built-in mock, so check it against the client's real release.
3. Check that it is listening by opening http://localhost:9000 in a browser. It should answer `TallyPrime Server is Running`.
4. Copy `.env.example` to `.env`. Set `TALLY_URL` (use the PC's LAN IP if Tally runs on another machine). Set `TALLY_COMPANY` only if several companies are open.
5. Start only the API and the client (not the mock):

   ```bash
   npm run server
   npm run client
   ```

Entries you create in the dashboard are sent into the company (see [Writing to TallyPrime](#writing-to-tallyprime)); set `TALLY_WRITE=off` in `.env` for a read-only connection.

Until the first successful sync, the dashboard shows a "Connecting to TallyPrime…" card with the error from Tally and the steps above. If Tally goes offline later, the last data stays on screen with an "offline" banner, and the connector retries every 5 s.

## Windows installer (for a client's PC)

`npm run installer` (run it on Windows) builds, in `installer/out/`:

- **`TallyDashboard-Setup.exe`**: one file to give to the client. About 45 MB, and nothing needs to be installed first (it carries its own copy of Node.js and the database).
- `TallyDashboard-Setup.zip`: the same package as a zip (unzip it and double-click `Install.bat`).

**What the client does:** double-click the file. Setup asks three short questions (the TallyPrime address, which company if several are open, and optionally the team's names), checks that Tally answers and tells them what to fix if not, then starts the dashboard and opens it. It installs for the current user only, with **no administrator rights**, into `%LOCALAPPDATA%\TallyDashboard`. It adds a **Tally Dashboard** icon to the Desktop and starts the dashboard in the background whenever the PC starts.

**What is different from the demo:** the installed copy runs with `DEMO_DATA=off`. It starts with an empty database; it does not invent follow-ups, messages, contacts, CRM stages or account managers, and it never replaces data with demo data (the demo reseeds every month). Customers have no contacts until someone adds them, new customers start at the *New* stage, and the account managers are the names entered in Setup (or *Accounts Team*).

Inside the install folder: `app\.env` (settings), `data\` (the database: back it up), `logs\app.log`, `restart.cmd`, `Uninstall.cmd` (keeps the data) and a short `README.txt` for the client. Running Setup again **updates** in place and keeps the settings and data. The dashboard stops gently (the database is closed properly), and a second copy refuses to start while one is running.

Limits to know about:

- The file is **not code-signed**, so Windows SmartScreen shows "Windows protected your PC": the client clicks *More info → Run anyway*. A code-signing certificate (bought from a certificate authority) removes the warning.
- It needs Windows 10 or 11 and a 64-bit PC.
- Links inside WhatsApp messages (invoice and ledger viewer links) point at `http://localhost:4000`, so **customers cannot open them**: they only work on the client's own PC. Fixing that needs a public address, which comes with the cloud version.
- Sending WhatsApp messages by API still needs the Meta setup described above; without it the Send button opens WhatsApp Web.
- Only tried against the built-in mock Tally. Try it against the client's real Tally before relying on it.

For IT staff, Setup can run without questions: set `TD_NONINTERACTIVE=1` and `TD_TALLY_URL`, `TD_COMPANY`, `TD_MANAGERS` (and `TD_DIR`, `TD_PORT`, `TD_DB_PORT`, `TD_NO_SHORTCUTS=1`, `TD_NO_BROWSER=1`) before starting it.

**First sign-in.** Every new installation starts with the username `admin` and the starting password `Welcome@123` (set in `DEFAULT_SIGN_IN` at the top of `scripts/setup.js`; change it there and build the installer again). The user signs in with it and is made to choose their own password at once; the starting password then stops working. For a different sign-in per client, either:

- build a setup that carries it: `npm run installer -- --admin-user acme.traders --admin-password Welcome-2026` (both flags, the password at least 8 characters and without quote marks). The password is inside that file, so keep it private. Each build empties `installer/out`, so copy the setup file somewhere before building the next client's; or
- set `TD_ADMIN_USERNAME` and `TD_ADMIN_PASSWORD` before starting an ordinary setup.

The starting password stays in `app\.env` as `ADMIN_START_PASSWORD` and is only used until the first change. If a client forgets their own password afterwards, set `ADMIN_PASSWORD` in `app\.env` and restart.

## Sign-in and clients

The dashboard asks for a sign-in. There is one **administrator**, the **users** they add (see [Users and permissions](#users-and-permissions)), optionally a **super admin** above them, and one account for each **client** whose TallyPrime connects through the [Tally Connector](#tally-connector-when-the-dashboard-cannot-reach-the-tally-pc).

**How long a sign-in lasts.** A refresh keeps the sign-in. The sign-in screen has a tickbox, "Keep me signed in on this device", ticked by default:

- **Ticked** — the sign-in lasts `REMEMBER_DAYS` (default 7) days without being used, and every visit renews it, so a phone or PC that is opened now and then stays signed in. It survives closing the browser.
- **Not ticked** (a shared or public PC) — the sign-in ends when the browser is closed, and in any case after 12 hours (`SESSION_MS` in `server/auth/accounts.js`).

"Sign out" ends it at once, and so does changing the password (every other sign-in of that account ends). A browser holds one sign-in at a time: signing in as another account in the same browser replaces the first (use a private window to be in two at once). `REMEMBER_DAYS=0` switches the tickbox's effect off, so every sign-in ends when the browser is closed. Only a hash of the sign-in key is stored on the server, in the `sessions` table.

**Administrator.** The first start creates the username `admin` with a random password and writes both to `<data folder>/admin-login.txt`. You choose your own password at the first sign-in, and the file is deleted. If the password is forgotten, set `ADMIN_PASSWORD` in `.env` and restart.

**Clients** (menu → *Clients*):

1. **Add client:** business name, username and a password. Their sign-in is **off** until you switch it on, so accounts can be prepared now and handed out later. They choose their own password at the first sign-in.
2. **Connector setup:** shows the dashboard address (and, only as a fallback, the client's **own connection key**). On their PC, Tally Connector signs in with **the same username and password as the dashboard** (once they have chosen their own password there), so every client uses the same Setup file and the same address, and only the sign-in differs. A client's own key still works for connectors that were set up with it.
3. **Open** shows their dashboard in your browser tab, with a *Client: …* label in the top bar. What you enter there goes into their books. Other tabs are not affected.

**Separation.** Each client runs as a separate copy of the dashboard, with its own process and its own database in `<data folder>/clients/<id>/` (back these up too). The copy listens only on the dashboard's own computer and answers only requests the main dashboard passes on after checking the sign-in. *Remove client* ends their sign-in and connector key and keeps their data folder. A client's log is `dashboard.log` in that folder.

**Before you have many clients, or give them access over the internet**

- Each client copy used about 260-290 MB of memory in testing. Plan the server's memory accordingly.
- Each client uses three local ports from `CLIENT_PORT_BASE` (4600, then 4603, 4606 …).
- Passwords and connection keys cross the network with every sign-in and sync. Outside your own network, put the dashboard behind **HTTPS** (a reverse proxy that sends `X-Forwarded-Proto`) or a VPN.
- A client's copy does not send through the WhatsApp Business API (Send opens WhatsApp Web), so nothing goes out from your number on their behalf.

`AUTH=off` removes the sign-in, and the client accounts and users with it.

### Users and permissions

| Level | Who | What they can do |
| --- | --- | --- |
| Super admin | whoever supplies the dashboard | Runs the product, not the business: connection status, app version, *Clients*, how many users the administrator may add, and a new password for an administrator who is locked out. Sees the books only during support access |
| Administrator | the business | Everything in their dashboard, and adds, edits, switches off and deletes users |
| User | their staff | What their access type allows |

**Super admin.** There is none until a password for one is configured, and no default password exists. The configured password is used for the first sign-in only: the super admin then has to choose their own, which stays until a different one is configured (also the way back in if it is forgotten). Either set `SUPER_ADMIN_PASSWORD` in `.env` and restart, or build the installer with `npm run installer -- --super-password "..."` (only a hash goes into the setup). The username is `superadmin` unless `SUPER_ADMIN_USERNAME` (or `--super-user`) says otherwise. Without a super admin the administrator keeps the *Clients* screen and may add any number of users.

**Support access.** By default the super admin sees none of the business's figures, customers or staff. The administrator can switch on **Allow support access** (under *Users*): for 24 hours the super admin can then look at everything, read-only. It can be switched off at any time. When the super admin resets the administrator's password, the administrator is told at their next sign-in. Tell the business that the support account exists. This covers the dashboard's own books only: whoever manages the clients (the super admin when there is one) can always open a client's dashboard and see and change everything in it, so tell each client that.

**Users** (the people icon in the top bar, or account menu → *Users & permissions*):

- **Invite User:** email, name, access type and a starting password. No email is sent: the screen shows the details to pass on, and the user chooses their own password at the first sign-in (*Pending* until then).
- **Access types:** *Admin Rights* (everything), *Accountant Access*, *Purchase Manager*, *Sales Manager*, *Warehouse Access*. The **Users Permission** tab sets YES or NO for each feature and type; the Sales, Inventory and Purchase switches set a whole area at once. The starting values are in `server/shared/permissions.js`.
- **All Debtor Access** off means users of that type see only the customers in the Tally groups (or your own *Groups*) assigned to them under **Assign Users to Tally Group**. Totals that mix in other customers are left out for them.
- **Devices / Logout** shows who is signed in and signs them out. **Buy Slots** shows the slots in use; only the super admin changes the number (there is no payment in the dashboard).

The server applies all of this: a screen or button a user may not use is hidden, and the request behind it is refused.

**What the super admin is not.** In a local installation the computer belongs to the client, who could read or change the files on it. The super admin is a support sign-in, not a lock, and you can only use it at that computer or through remote desktop.

**Staff on other computers** open `http://<address of the computer running the dashboard>:4000` on the same network. If it does not open, allow the program through Windows Firewall on that computer.

## Tally Connector (when the dashboard cannot reach the Tally PC)

The dashboard normally calls TallyPrime itself (`TALLY_URL`), which only works when both are on the same PC or network. When the dashboard runs somewhere else (a server, the cloud, another office), install the **Tally Connector** on the Tally PC. It is a small program that makes an *outgoing* connection to the dashboard, so nothing is opened on the router and TallyPrime's port 9000 is never exposed.

```
dashboard  <--- (the connector calls out and waits here) ---  Tally Connector  ---> TallyPrime (localhost:9000)
```

The dashboard asks for something (a sync, an invoice to save, a bank-statement line); the connector takes the request, sends it to the local TallyPrime and carries the answer back. Only the transport changes: reading, writing, retrying and the "N to send to TallyPrime" queue all work as described above.

**Set it up (three steps)**

1. **Dashboard:** put `TALLY_VIA=connector` in `.env` and start it. It prints a **connection key** (`XXXX-XXXX-XXXX-XXXX`) and keeps it in `<data folder>/connector-key.txt`. Set `CONNECTOR_KEY` to choose your own.
2. **Build the setup** (on Windows): `npm run connector-installer -- --url https://dashboard.example.com` gives `installer/out-connector/TallyConnector-Setup.exe` (about 33 MB, nothing to install first, no administrator rights). It knows the address, so **one file serves every client**: each types their dashboard username and password. Without `--url` they type the address too. To make one that is **already connected** to a single Tally, so nobody types anything, add `--key XXXX-XXXX-XXXX-XXXX` (the key is then inside that file: treat it like a password).
3. **Tally PC:** double-click the setup. It installs for the current user into `%LOCALAPPDATA%\TallyConnector`, adds a **Tally Connector** icon to the Desktop, starts by itself when Windows starts, and opens its window. There, sign in once with the dashboard username and password and press **Connect** (the dashboard hands the connector that client's key; the password is not kept). The sign-in is refused until the person has chosen their own password in the browser, and it works for a client, for the people they gave Admin Rights, and, for a dashboard with no clients of its own, its administrator. TallyPrime must be open with the company loaded and its server on (F1 > Settings > Connectivity > Client/Server configuration > *Both*, port 9000), exactly as in [Connect to a real TallyPrime](#connect-to-a-real-tallyprime).

**The window** (an Edge or Chrome app window; closing it does not stop the connector)

| Page | What it shows |
| --- | --- |
| My Companies | "Your Tally is connected / not connected" with the reason in words and a picture of the link (the strap between TallyPrime and the dashboard is cut while they are not linked), and the companies you add with **Add Companies** (from those open in TallyPrime): GSTIN, last synced, status (with a filter), number of ledgers, **Choose Path** (the company's TallyPrime data folder, for backups) and remove. The first company in the list is the one the dashboard reads (one per connection key); with none added it reads TallyPrime's active company. **Manually Sync Now** opens the 4-step connectivity checklist when TallyPrime or the dashboard is not answering |
| Settings | TallyPrime's IP and port, **Sync Interval (m)**, **Auto Sync** and **Reverse Sync** (lets the dashboard write into TallyPrime; off = read only). *Advance Settings:* **ZIP Sync** (answers are gzipped on the way to the dashboard; on by default), **Delay Time (ms)** (250 by default: one request at a time with that pause, so TallyPrime is never flooded; 0 = requests go to it together), **Tally Backup** (daily) and **Select Drive**. Then the dashboard address and key |
| Support | A live checklist, the 4 connectivity steps with what the connector sees now, and recent activity |
| Tally Backup | A zip of each company's data folder in `<drive>\TallyConnectorBackup\<company>\`, made with Windows' own `tar.exe`; the newest 7 are kept. **Back up now** any time; with Tally Backup on, once a day by itself. TallyPrime may lock the files of an open company: the backup then says to close that company and try again |

The window runs on `http://127.0.0.1:47600` (this PC only; `TC_UI_PORT` changes it). It never shows the key again after it is saved.

**What happens when something is off**

- *Tally closed or its server off:* the window turns red and says what to switch on; entries made in the dashboard are kept as "not synced" and go in by themselves once Tally answers.
- *Connector off, PC asleep or no internet:* the dashboard says the Tally Connector is not connected (within about 15 seconds, and straight away for a save); entries wait the same way.
- *Dashboard restarted:* the connector reconnects by itself.
- A request the dashboard has already given up on is never run later, so a late write cannot create a duplicate.

Settings are in `%LOCALAPPDATA%\TallyConnector\data\config.json` (it holds the key), a log in `logs\app.log`, and `Uninstall.cmd` removes it with its settings. Running the setup again updates it and keeps the settings. For IT staff: `TC_NONINTERACTIVE=1`, `TC_DASHBOARD_URL`, `TC_KEY`, `TC_DIR`, `TC_NO_SHORTCUTS=1`, `TC_NO_BROWSER=1` before starting the setup. To run it from source: `npm run connector`.

Limits to know about:

- **Use HTTPS when the dashboard is not on your own network.** The key is what protects this link, and over plain `http://` on the internet the key, the passwords and your books can be read in transit. Put the dashboard behind an HTTPS address, or a VPN.
- **Free Cloudflare tunnel.** A quick tunnel (`cloudflared tunnel --url http://localhost:4000`, no account) is good for trying this out: sign-in, the connector and syncing all worked through one in testing. But its address changes every time it starts, and it does not carry the dashboard's live updates (the browser then refreshes by itself every so often instead). For real use, add your own domain to a free Cloudflare account and make a named tunnel with a fixed address; that one carries live updates too. A brand-new quick-tunnel address can take a minute to resolve: do not open it in the first seconds, or your resolver may remember "not found" for a while.
- **One connector per key.** Two connectors with the same key would take each other's requests, and signing in as the same client from two PCs hands both the same key. For several Tally PCs, add each as a [client](#sign-in-and-clients): every client has its own sign-in and key.
- The setup is **not code-signed**: Windows SmartScreen shows "Windows protected your PC" (*More info → Run anyway*).
- Only tried against the built-in mock Tally. The company list and ledger count in the window are plain TDL collections; check them against the client's real TallyPrime, and run `npm run verify-tally` against a test company first (that script calls TallyPrime directly, so run it on the Tally PC with `TALLY_VIA` unset).
- The window needs Microsoft Edge or Chrome (Windows 10 and 11 have Edge); without one it opens in the default browser instead.

## Configuration

Set these as environment variables or in `.env`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `TALLY_VIA` | `direct` | `connector` = reach TallyPrime through the [Tally Connector](#tally-connector-when-the-dashboard-cannot-reach-the-tally-pc) on the Tally PC instead of calling `TALLY_URL` |
| `CONNECTOR_KEY` | *(made on first start)* | The key the connector must present. Empty = one is made and saved in `<data>/connector-key.txt` |
| `AUTH` | `on` | `off` removes the sign-in and the client accounts |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | `admin`, *(random, in `<data>/admin-login.txt`)* | The administrator sign-in. A set `ADMIN_PASSWORD` is applied on every start |
| `CLIENT_PORT_BASE` | `4600` | Each client's own dashboard takes three local ports from here up |
| `REMEMBER_DAYS` | `7` | How many days a "Keep me signed in on this device" sign-in lasts without being used (every visit renews it). `0` = the tickbox does nothing, and every sign-in ends when the browser is closed (at most 12 hours) |
| `TRUST_PROXY` | `loopback` | Whose word to take about who is calling. The default trusts a program on the same PC (a Cloudflare tunnel, nginx), so the sign-in limit counts each visitor on their own and not the tunnel. `false` = the dashboard is reached directly; a number or address for a proxy on another machine |
| `LISTEN_HOST` | *(all addresses)* | `127.0.0.1` accepts connections from this computer only |
| `TALLY_URL` | `http://localhost:9000` | TallyPrime HTTP endpoint |
| `TALLY_COMPANY` | *(empty)* | Company to read and write (`SVCURRENTCOMPANY`); empty = Tally's active company |
| `TALLY_WRITE` | `on` | `off` keeps entries in the dashboard only (a read-only connection) |
| `TALLY_SALES_LEDGER`, `TALLY_PURCHASE_LEDGER` | `Sales`, `Purchase` | The ledgers invoices and purchase bills post against. Created in TallyPrime if missing |
| `TALLY_SALES_RETURN_LEDGER`, `TALLY_PURCHASE_RETURN_LEDGER` | `Sales Returns`, `Purchase Returns` | The same for credit notes and debit notes |
| `TALLY_CASH_LEDGER`, `TALLY_BANK_LEDGER` | `Cash`, *(empty)* | Where cash receipts and other receipts go. Empty bank = the first ledger under Bank Accounts |
| `TALLY_GODOWN`, `TALLY_POST_GST` | `Main Location`, `off` | Godown used on stock vouchers; `on` also sends the GST rate of a new stock item |
| `TALLY_SUSPENSE_LEDGER` | `Suspense` | The ledger bank statement lines go to when you choose to post them without one. Created under Suspense A/c if missing |
| `SYNC_INTERVAL_MS` | `60000` | Poll interval while connected (one minute: gentle on TallyPrime) |
| `TALLY_TIMEOUT_MS` | `20000` | Timeout per Tally request |
| `PORT` | `4000` | Connector API port (the Vite proxy follows it) |
| `DATABASE_URL` | *(empty)* | Postgres connection string. Empty = the built-in development database started by `npm run dev` |
| `DATABASE_POOL_SIZE` | `5` | Maximum Postgres connections |
| `DEMO_DATA` | `on` | `off` for a real company: start empty, invent nothing, never reseed. The installer sets it |
| `ACCOUNT_MANAGERS` | demo names, or *Accounts Team* when `DEMO_DATA=off` | Comma-separated names customers can be assigned to |
| `DATA_DIR`, `DEV_DB_PORT` | `<app>/data`, `54329` | Where the built-in database keeps its files, and its port (used by `scripts/run-all.js`, the installed app's launcher) |
| `WHATSAPP_MODE` | *(auto)* | `web`, `cloud` or `demo`. Empty = `cloud` if the two values below are set, else `web` |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | *(empty)* | WhatsApp Business Cloud API credentials (for delivery ticks) |
| `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` | *(empty)* | Webhook verify token (you choose it) and the app secret that signs webhook calls |
| `WHATSAPP_API_VERSION` | `v21.0` | Graph API version |
| `AUTO_REMINDERS`, `AUTO_REMINDER_HOUR` | `on`, `10` | Switch automatic payment reminders off, and the hour (0-23, server time) after which a day's reminders go out |
| `MOCK_WHATSAPP_PORT`, `MOCK_WHATSAPP_SPEED` | `9100`, `1` | Simulator port and speed (demo mode) |

Business rules are in `server/config.js`:

| Rule | Value | Used for |
| --- | --- | --- |
| `overdueAlertDays` | 45 | "Beyond 45 days" receivables alert |
| `badDebtDays` | 180 | Bad debtors (parties with bills more than 180 days overdue) |
| `upcomingWindowDays` | 7 | Invoices due and upcoming payments |
| `slowCollectionDays` | 60 | Alert when the amount-weighted bill age is above this |
| `cashHealthyRatio` | 0.25 | Cash & bank is "Healthy" if it is at least 25% of payables |

## Writing to TallyPrime

The sync works both ways. What TallyPrime holds is read into the dashboard every minute (one request at a time, and nothing is asked until a company is open), and what you create in the dashboard is written back into the company. Saving an entry on a Create Entries screen sends it to TallyPrime straight away, as an XML *import*, and the entry then records how that went. Whatever TallyPrime accepted comes back through the normal sync, so the Invoices, Receipts, Stock Items and Collection Center screens show it like anything else in the books.

| Entry | What TallyPrime gets |
| --- | --- |
| Invoice | A **Sales** voucher: customer debited, the sales ledger credited, a "New Ref" bill with the credit period taken from the due date |
| Credit Note, Debit Note | A **Credit Note** / **Debit Note** voucher against the sales-returns / purchase-returns ledger; "against invoice (or bill) no." becomes an "Agst Ref" bill, otherwise it stays on account |
| Purchase Bills | A **Purchase** voucher, sent when the bill is *approved* (a bill still **To review** is not sent) |
| Receipts | A **Receipt** voucher: the bank (or Cash) debited, the customer credited. The ticked invoices are settled in order ("Agst Ref") and anything left over stays on account. *Received in* picks the ledger; empty means the first ledger under Bank Accounts |
| Contra Entry, Journals | A **Contra** / **Journal** voucher between the two ledgers |
| Sales Order, Purchase Order, Delivery Note, Receipt Note | The stock voucher of that name with one item line. These need an *Item* and a *Quantity*, because TallyPrime has no order or note without stock |
| Stock Journal | A **Stock Journal**: the source item consumed, the destination item produced |
| Ledger | A ledger master: group, GSTIN, phone and opening balance (bill-wise for debtors and creditors) |
| Stock Item | A stock item master with its opening quantity, rate and value. Its unit and stock group are created first if they are missing. The GST rate is only sent with `TALLY_POST_GST=on` |
| Bank statements | One **Receipt**, **Payment** or **Contra** voucher per transaction, when the statement is approved (see *Bank statements* below) |
| Customer contacts and payment term | Saved in *Set Contact Details* or *Advanced settings*: written onto the customer's **ledger** as its email, CC emails, mobile and second phone number (the primary contact first) and its default credit period. Only contacts someone saved are sent, never the invented demo ones, and nothing is ever blanked in TallyPrime. The same retry and *N to send* handling as entries applies |

**What an entry says about itself**

- **Posted**: TallyPrime has it. Editing it changes it there too (a voucher is *altered*, a master is *altered*, renames included). Deleting it removes it there first: a voucher is *cancelled* (TallyPrime keeps its number), a ledger or stock item is *deleted*. If TallyPrime will not let it go, for example a ledger that has vouchers, you are asked whether to remove only the dashboard's copy.
- **Error**: TallyPrime answered and refused. Its reason is shown in the dialog (the form stays open so you can fix it) and when you hover over the chip. Save again to send it again.
- **Not synced**: saved here but not in TallyPrime. Either TallyPrime could not be reached, in which case it is tried again by itself after each successful sync (about once a minute, for as long as it takes), or it was never sent (sample entries, or `TALLY_WRITE=off`). The top bar shows **N to send to TallyPrime**; click it to send them all (ledgers and stock items first).

**Bank statements.** *Banking To Tally* reads an uploaded statement (.xls, .xlsx or .csv, up to 10 MB) into its transactions and posts them line by line.

- **Reading:** the header row is found by its words (Date, Narration, Withdrawal, Deposit, Balance, or one Amount column with Dr/Cr), so no bank has to be chosen. Dates are read day first, the order of a statement that lists the newest line first is turned around, wrapped narrations are joined, and the running balance is checked: if it only adds up with withdrawals and deposits swapped, they are swapped back and you are told. A file with no transactions table is refused with the reason.
- **Suggesting a ledger for every line**, never applying it: a payee you posted before is remembered; an invoice or bill number in the narration names the customer or supplier and what it settles; the words of a customer, supplier or other ledger name in the narration (UPI, NEFT, RTGS and IMPS jargon is ignored, `&` and `AND` are the same, a name cut short by the bank still matches, an ambiguous name gets no guess); bank charges, interest and cash deposits or withdrawals; and, weakest, an amount that is exactly one open bill. Each suggestion says why, and you accept it per line or with *Use N suggestions*. Suggestions come from TallyPrime's ledgers and open bills as of the last sync.
- **Reviewing:** choose the bank ledger (the account's name or last four digits are matched against TallyPrime's bank ledgers), choose or change a ledger per line, untick a line to skip it, or tick *Post lines without a ledger to Suspense* (a ledger called `Suspense`, created if needed; `TALLY_SUSPENSE_LEDGER`). A line that is in an earlier statement (the same file again, or an overlapping period) is skipped and says where it is. A line with the same date and amount as a voucher already in TallyPrime is flagged *Looks like Receipt 12 already in TallyPrime*, with a button to skip those.
- **Posting:** *Approve & post* sends each ticked line as a **Receipt** (money in), a **Payment** (money out) or a **Contra** (the other ledger is Cash or a bank account), numbered `DB-BR-0001`, `DB-BP-0001`, `DB-BC-0001`. A customer or supplier line settles the invoices or bills it names ("Agst Ref") and puts the rest on account. A line TallyPrime refuses is marked with its reason and the others still go; fix it and post again. If TallyPrime cannot be reached the run stops, the statement shows under **Approved**, and the lines are sent by themselves once it answers. A line posted once is never posted twice, and what you confirmed is remembered for the next statement.
- Deleting a statement removes it and its transactions from the dashboard only; vouchers already posted stay in TallyPrime.

**Rules worth knowing**

- Every voucher has a number. If you leave it empty the dashboard gives it one (`DB-INV-0007`, `DB-RCT-0003` ...). These numbers are never handed out twice, not even after the entry is deleted, and if TallyPrime says one is taken the next one is used.
- Customers, suppliers and the ledgers you type in contra or journal entries **must already exist in TallyPrime**. They are never created for you, so a typo cannot add a ledger to the books. Create the ledger first (Create Entries > Ledger). The Sales, Purchase, Sales Returns and Purchase Returns ledgers the simple entries post against *are* created when they are missing (names below).
- A send whose answer never arrived is looked up in TallyPrime before it is tried again, so it is not created twice.
- Sending is one entry at a time. A refused entry never blocks the others.
- **Not sent, because TallyPrime has no place for them:** reminders, follow-ups, CRM stages, account managers and the automatic-reminder settings stay in the dashboard.

**Before you point this at a real company.** Everything above has been run against the built-in mock, which checks imports the way TallyPrime does (balanced vouchers, ledgers that exist, no duplicate numbers), not against a real TallyPrime. **Run the self-check on a test company or a backup first**:

```bash
npm run verify-tally -- --company "Name of the open test company"
```

It uses the same code the dashboard writes with, against the TallyPrime in `TALLY_URL`. It creates a few records named `ZZ Verify ...` and one voucher of every kind the dashboard sends, reads each back from TallyPrime, changes it, cancels it and deletes the records again, and prints PASS or FAIL for each step with TallyPrime's own message. It refuses to run unless `--company` names the open company exactly, and it leaves the Sales, Purchase, Sales Returns and Purchase Returns ledgers in place if it had to create them. `--date YYYY-MM-DD` sets the voucher date (it must be inside the company's books) and `--keep` leaves the test records for you to look at. TallyPrime writes what it rejected to `Tally.imp` in its folder.

Pieces that follow TallyPrime's documentation but are untested against a real one, and are exactly what the self-check settles: cancelling a voucher, deleting a master, the stock vouchers (orders, notes, stock journal; the company needs order processing and delivery / receipt notes switched on in TallyPrime's features), bank allocations on receipts, the GST rate on stock items, and the credit-period tag used for a customer's payment term (the email and mobile tags are documented; the self-check prints whether the credit period reads back). Reading bank statements was tested on files made to look like HDFC, ICICI and SBI exports (.xls, .xlsx and .csv), not on real ones: check the first upload from each bank before posting it.

## Tally data sources

Each sync sends nine requests, one after another (sending is described above). Every request sets `SVEXPORTFORMAT = $$SysName:XML`, plus `SVCURRENTCOMPANY` when one is configured.

| Data | Request | Parsed as |
| --- | --- | --- |
| Receivables | Report export `Bills Receivable` (`TALLYREQUEST` Export Data) | Sibling groups `BILLFIXED`/`BILLCL`/`BILLDUE`/`BILLOVERDUE` zipped by index; amount = −BILLCL |
| Payables | Report export `Bills Payable` | Same, with amount = BILLCL |
| Cash & bank | TDL collection, TYPE `Group`, `SYSTEM Formulae` filter for Cash-in-Hand, Bank Accounts and Bank OD A/c | Cash & bank = −Σ closing balances |
| Cash & bank accounts | TDL collection, TYPE `Ledger`, FETCH `Name`, `Parent`, `ClosingBalance`, filter `$Parent = "Cash-in-Hand" OR $Parent = "Bank Accounts" OR $Parent = "Bank OD A/c"` | One row per account on the Cash & Bank page. Optional: if Tally rejects it, the sync carries on and the page shows the group totals only |
| Vouchers (last 12 months) | TDL collection, TYPE `Voucher`, FETCH includes `AllLedgerEntries`, `SVFROMDATE` = today − 365 days | Sales and receipts this month, invoices (bill allocations + credit period), receipts (invoices settled + bank-allocation payment mode), last payment per customer |
| Party ledgers | TDL collection, TYPE `Ledger`, filter `$$IsBelongsTo:$$GroupSundryDebtors OR $$IsBelongsTo:$$GroupSundryCreditors`, `COMPUTE DashPrimary : $_PrimaryGroup` | Tally group of each customer, vendor advances. Optional: if Tally rejects it, the sync continues without groups |
| Company | TDL collection, TYPE `Company`, FETCH `Address`, `StateName`, `PinCode`, `GSTRegistrationNumber` | Company name and the seller block on the tax invoice |
| Stock items | TDL collection, TYPE `StockItem`, FETCH `Parent`, `Category`, `BaseUnits`, `ClosingBalance`, `ClosingRate`, `ClosingValue` | The Inventory card and the Stock Items page. Tally exports the value of stock on hand as a debit (negative), so it is flipped. Optional: if Tally rejects it, the Inventory card shows a dash and the rest still syncs |
| Sales lines (last 12 months) | TDL collection, TYPE `Voucher`, FETCH `AllInventoryEntries.StockItemName`, `.BilledQty`, `.Rate`, `.Amount`, same dates as the vouchers | Quantity and value sold per item on the Stock Items page (sales vouchers only; orders, notes and returns are ignored). Optional: if Tally rejects it, the sold columns show a dash |

Opening an invoice in the viewer sends one more request: a TYPE `Voucher` collection filtered on `$VoucherNumber` for that invoice's date. It fetches `AllInventoryEntries` (item, HSN, batch, quantity, rate, discount), `AllLedgerEntries` (CGST/SGST/IGST ledgers), `PartyGSTIN`, `StateName` and the buyer address. The result is cached until the next sync that changes the data.

Tally signs debit balances as negative. The parser accepts dates as `1-Apr-25`, `1-Apr-2025` or `20250401`, and amounts with `Dr`/`Cr` suffixes. It strips control characters that Tally sometimes emits and converts a `LINEERROR`, a timeout or `ECONNREFUSED` into a readable message.

## API

| Method & path | Description |
| --- | --- |
| `GET /api/health` | Liveness check and whether Tally is connected |
| `GET /api/auth/me`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/password` | Sign-in. Everything else below needs the session cookie, except health, the WhatsApp webhook and the connector's routes |
| `GET/POST /api/admin/clients`, `PATCH/DELETE /api/admin/clients/:id`, `POST /api/admin/clients/:id/new-key` | Client accounts (administrator only). The administrator reads a client's dashboard by sending `X-Workspace: <client id>` with any other request |
| `GET /api/status` | Connection status: `connected`, `company`, `lastSyncAt`, `lastError`, `durationMs`, `outbox`: `{ enabled, waiting, failed }`, the entries not in TallyPrime yet and the ones it refused, and `connector`: `{ enabled, online, lastSeenAt, version, host, tallyReachable, reverseSync }` (with `TALLY_VIA=connector`) |
| `GET /api/agent/hello`, `GET /api/agent/poll`, `POST /api/agent/jobs/:id/result`, `POST /api/agent/sync` | Used by the Tally Connector only; every call needs `Authorization: Bearer <connection key>` (401 otherwise, 404 when `TALLY_VIA` is not `connector`). `poll` is a long poll that hands over the requests for TallyPrime, `result` returns TallyPrime's answer, `sync` is the connector's "Sync Now" |
| `POST /api/sync` | Sync with Tally now (502 if Tally fails) |
| `GET /api/dashboard` | All dashboard data: `netWorking`, `kpis`, `highlights`, `alerts`, `priorities`. Returns 503 with the status until the first sync |
| `GET /api/receivables` | Open customer bills, most overdue first |
| `GET /api/collections` | Customer-wise collections view, summary strip, filter options and settings |
| `GET /api/invoices` | Sales invoices with balance due and status. Each also has `paid` (amount minus balance), `payments[]` (`{ date, number, kind: Receipt or Credit note, mode, amount }`, oldest first, from the receipt and credit-note vouchers that settle it), `earlier` (paid before the 12-month window, so not itemised) and `waiting` (receipts saved here that TallyPrime has not taken yet) |
| `GET /api/ledgers` | Customers with email, phone, receivables and account manager |
| `GET /api/cash-bank` | Cash & bank by group and account (`total`, `groups[]: { name, balance, accounts[]: { name, balance }, other }`, `detail`: false when Tally would not list the accounts). Needs the *Cash & Bank Balance* permission |
| `GET /api/receipts` | Payments received with invoices settled and payment mode |
| `GET /api/stock?from=&to=` | Stock items with closing quantity and value, average cost price, and quantity sold, sales value, average sales price and last sale date (for the `from`..`to` dates, "YYYY-MM-DD", or the whole 12 months), plus the groups and categories (`available: false` if Tally returned no items, `salesAvailable: false` if it returned no sales lines) |
| `GET /api/purchases` | Purchase bills (open and paid, each with its payment numbers), the open ones by supplier, totals, the payables timeline, month-end receivables vs payables, and suppliers that are also customers (`setOff`) |
| `GET /api/payments` | Payment vouchers of the last 12 months with the bills each settled |
| `GET /api/debit-notes` | Debit notes of the last 12 months with balance, status (`open` / `closed`) and reference |
| `GET /api/entries?kind=` | Entries made on the Create Entries screens, newest first (`kind`: invoice, sales-order, ledger, purchase-bills, bank-statements, purchase-order, debit-note, credit-note, delivery-note, receipt-note, stock-item, contra, stock-journal, receipts, journals) |
| `POST /api/entries` | Save an entry `{ kind, party, date, amount, number?, narration?, channel?, details? }` and send it to TallyPrime (201). The answer is the entry with its `status` (`posted`, `error` with `tallyError`, or `not_synced`), its voucher `number` and `tallyId`. `details` holds the fields of that kind, such as a journal's `dr` and `cr` ledgers. 400 with the reason when a field is missing or wrong |
| `PUT /api/entries/:id` | Change an entry (only the fields sent) and send the change: alters it in TallyPrime when it is there. A purchase bill's `status` can be set to `review` or `approved` (approving sends it); no other status can be set from here |
| `DELETE /api/entries/:id` | Delete an entry, and from TallyPrime first when it is there (502 with `canForce` if TallyPrime refuses). `?force=1` removes only the dashboard's copy |
| `POST /api/entries/:id/send` | Send an entry to TallyPrime again, for example after fixing what it refused |
| `POST /api/bank-statements?name=` | Upload a statement: the raw file as the body (`application/octet-stream`, up to 10 MB). It is read into transactions and saved as a statement entry (201), or refused with the reason (422). Lines that are already in an earlier statement start out skipped |
| `GET /api/bank-statements/:id` | A statement with its lines, the ledger suggested for each (`suggestion`: `ledger`, `confidence`, `reason`, `invoices`), whether each looks already entered in TallyPrime (`hint`), the ledgers and bank ledgers to choose from |
| `PUT /api/bank-statements/:id` | Save choices: `{ bank?, suspense?, lines: [{ id, ledger?, invoices?, skip? }] }`. A posted line cannot be changed |
| `POST /api/bank-statements/:id/post` | Save the choices, approve the statement and send its lines to TallyPrime: `{ statement, view }`. 400 when the bank ledger is missing, nothing is left to post, or a line has no ledger and Suspense is not on |
| `POST /api/entries/send-pending` | Send everything not in TallyPrime yet (optionally `{ kind }`), ledgers and stock items first: `{ tried, sent, failed, waiting, firstError }` |
| `GET /api/entries/options` | What the forms suggest: customers (with their Tally group), suppliers, every ledger in TallyPrime, the open invoices of each customer, stock items and groups, and `tallyWrite` (whether sending is on) |
| `POST /api/customers/update` | Change a customer's CRM stage or account manager: `{ party, stage?, manager? }` |
| `GET /api/customers/history?party=` | Everything sent to or logged for a customer, newest first, plus the account manager: `{ party, manager, entries }` |
| `POST /api/followups` | Add a task `{ party, dueDate, note, ptpAmount? }`. The date cannot be in the past and the details are required. Returns 201 |
| `GET /api/invoices/detail?number=` | One invoice for the viewer: `{ invoice, company, detail, asOf }`, where detail holds the buyer, items and taxes from Tally and `asOf` is when the balance was read. 404 if the number is unknown |
| `GET /api/customers/profile?party=` | Saved contacts, reminder schedule, payment term and account manager for a customer, plus the allowed values |
| `PUT /api/customers/profile` | Save any of `{ party, contacts: [{ email, phone, whatsapp, primary }], autoReminder, reminderType, reminderEvery, reminderDays, paymentTermDays, manager }`. Phone numbers are 10 digits; exactly one contact is primary. `reminderType` is `frequency` (every `reminderEvery` days) or `datewise` (on each of `reminderDays`, 1-365, days after the invoice date). Datewise needs at least one day. 400 otherwise. Contacts and `paymentTermDays` are also written to the customer's ledger in TallyPrime; the answer carries `tally`: `{ state: "sent" \| "unchanged" \| "none" \| "pending" \| "error" \| "off", error }` |
| `GET /api/customers/missing-contacts` | Customers with no saved email or no phone/WhatsApp number: `{ count, customers: [{ party, missing }] }` |
| `POST /api/settings` | Turn auto-reminders on or off: `{ autoReminders: true }` or `false` |
| `GET /api/reminders` | Communication log and this month's reminder count |
| `POST /api/reminders` | Log a message `{ party, billRef, amount, channel, kind, to?, message?, via? }`. `channel` is WhatsApp, Email, SMS or Call; `kind` is reminder, invoice, receipt or ledger. With `channel: "WhatsApp"` and `via: "api"` the message is first sent through the WhatsApp API (to `to[0]`) and its delivery is tracked; 502 with WhatsApp's reason if it refuses |
| `GET /api/auto-reminders/schedule?party=&type=&days=&every=` | The reminder dates for a customer with the settings being edited: `type` is `datewise` (`days` like `1,20,25`) or `frequency` (`every`). Returns the upcoming dates with the invoice, amount, due date and where each falls against it, how many were sent or passed, whether it can be sent and to which number |
| `POST /api/auto-reminders/run` | Send the reminders due today now (the scheduler does this by itself). `?dryRun=1` only lists them; with it, `&today=YYYY-MM-DD` shows another day |
| `GET /api/whatsapp` | How "Send WhatsApp" works: `{ mode: "web" \| "cloud" \| "demo", tracked, demo }` |
| `GET /api/whatsapp/latest` | Ticks for the rows: the newest message sent through the API per document, `{ messages: [{ kind, party, billRef, deliveryStatus, sentAt, deliveredAt, readAt, deliveryError }] }` |
| `GET /api/whatsapp/webhook` | Webhook verification for Meta (`hub.mode`, `hub.verify_token`, `hub.challenge`); 403 on a wrong token |
| `POST /api/whatsapp/webhook` | Delivery receipts from WhatsApp. Requires a valid `X-Hub-Signature-256`; 401 otherwise |
| `POST /api/reminders/bulk` | Log many messages `{ channel, kind, items: [{ party, billRef, amount }] }` |
| `GET /api/followups` | Follow-up tasks |
| `POST /api/followups/:id/done` | Mark a follow-up as done |
| `GET /api/events` | Server-Sent Events: `dashboard` when data changed, otherwise `status`; `whatsapp` when a message was delivered, read or failed; 25 s keep-alive |

## Project layout

```
mock-tally/   server.js (HTTP + XML protocol), data.js (seeded demo books), imports.js (accepts vouchers and masters like TallyPrime; saved in data/mock-tally-state.json)
mock-whatsapp/ server.js (simulated WhatsApp Business API that sends signed delivery receipts)
              (mock-tally also has demo helpers: POST /__mock/invoice books a new invoice, /__mock/receipt a payment, /__mock/reset restores the books)
server/       index.js (routes, SSE), config.js
  auth/       http.js (sign-in in front of the API, client admin routes), accounts.js (accounts and sessions), passwords.js
  clients/    instances.js (one dashboard per client: starts them, passes requests on to them)
  agent/      bridge.js (the link to the Tally Connector: connection key, request queue, long poll)
  tally/      requests.js (XML envelopes), client.js (HTTP + parsing, imports), parse.js, post.js (entries, bank lines and customer details -> vouchers and masters, and sending them)
  services/   sync.js (polling, snapshot, events), metrics.js (dashboard maths), insights.js (dashboard sections below the priorities),
              views.js (Collection Center, Invoices, Receipts and Ledgers data),
              entries.js (Create Entries: what each kind may hold, checking what the browser sends, the lists the forms suggest),
              outbox.js (sends entries to TallyPrime, records the outcome, retries after a sync, deletes there too; posts a statement line by line),
              bankStatement.js (reads .xls / .xlsx / .csv statements into transactions), bankMatch.js (suggests a ledger per line), bankStatements.js (upload, review data, saving choices, posting),
              whatsapp.js (WhatsApp Cloud API: send a message, verify and apply delivery receipts),
              autoReminders.js (the automatic payment reminders: dates, scheduler, sending)
  store/      db.js (follow-ups, communication log, contacts, CRM stages, settings, snapshots), pg.js (Postgres connection and tables),
              bank.js (the transactions of bank statements and the payee rules; the sample statements' transactions)
scripts/      verify-tally.js (`npm run verify-tally`: checks every kind of write against a test company in TallyPrime), dev-db.js (development Postgres for `npm run dev`), run-all.js (database + dashboard in one process, for the installed app), setup.js (the installer's wizard)
installer/    build.mjs (`npm run installer`), SetupStub.cs (the Setup.exe, shared with the connector's), Install.bat, win/ (start, stop, open, uninstall scripts and the client's readme),
              build-connector.mjs (`npm run connector-installer`), connector-win/ (the same for the Tally Connector)
connector/    The Tally Connector for the Tally PC, with no libraries of its own: agent.js (the window's server), lib/link.js (the link to the dashboard and to TallyPrime), lib/tally.js, lib/config.js, ui/ (the window), setup.js (the installer's last step)
client/src/   App.jsx, auth.jsx (sign-in), lib.js (API, formatting, live data, router, CSV export), exportFiles.js (Excel .xlsx and print-to-PDF exports)
              styles.css, collections.css, sales.css, modals.css, topbar.css, ticks.css, advanced.css, datepicker.css, stock.css, bank.css
  components/ Sidebar (the main menu across the top and the Ctrl K page search), MoneyScene (the 3D stacks), PromoCarousel, ui.jsx (WhatsApp/SMS icons, sortable headers,
              pagination, date range, popover), TopBar.jsx, SendModals.jsx + CollectionModals.jsx (Send on WhatsApp/SMS, add task, history,
              contacts and reminder settings, tax invoice viewer), Ticks.jsx (delivered / read ticks and notification)
  pages/      Dashboard, CollectionCenter, Invoices, Receipts, Ledgers, Entries (the 14 Create Entries pages), Purchases, Banking, StockItems, Clients, Placeholder
  entries/    config.js (the fields of each entry form); components/EntryForm.jsx is the dialog; components/StatementReview.jsx reviews a bank statement; entries.css
```

## Production next steps

- **Storage:** run a managed Postgres, keep per-company data separate, and add schema migrations (the tables are currently created on start-up). Keep daily snapshots per company for real month-over-month figures and trends. If you run more than one API instance, read from Postgres instead of the in-memory copy.
- **Auth and multi-tenancy:** add sign-in and roles, and support several companies or Tally instances per account.
- **Connector placement:** done: the [Tally Connector](#tally-connector-when-the-dashboard-cannot-reach-the-tally-pc) runs on the Tally PC and calls out to the dashboard. What is left: a key per company or account instead of one per dashboard, sign-in on the dashboard itself, a code-signed setup, and running it as a real Windows service (today it starts with the user's session).
- **Incremental sync:** use `$AlterID` and `LastVoucherDate` to fetch only changed vouchers, and back off while Tally is busy.
- **Real reminders:** add approved WhatsApp template messages (needed for first contact outside the 24-hour window), send the bulk buttons through the API, and add email and SMS providers with their own delivery receipts and opt-outs.
- **Reliability:** add structured logging, metrics and alerting on sync failures, plus tests for the parsers using exported XML from real Tally companies.
- **Data accuracy:** handle multi-currency, bill-wise advances and on-account entries, and voucher types defined by the user.
