# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

- Budgets: the page now reads at a glance. At the top, what is left to spend in the period, with a "today" marker; beside it, the envelopes to watch, by name. Envelopes are aligned rows (icon picked from the name, bar, amount left in large type), with those not started yet grouped at the bottom; "Edit" and "Delete" move to the "⋯" button. The icon of an envelope or a savings jar can be changed by hand in its edit window. On a wide screen the page is centred
- Envelopes in the accounts summary and the Cockpit: same look as the Budgets page (icon, amount left first, bar). An envelope can be pinned from the "⋯" button of its row, or from "Pin an envelope" in the summary. In "To do", one line reports envelopes over their limit and opens the Budgets page
- Accounts summary: opened on a wide screen, it sits beside the page instead of covering it, on every page, as it does beside the Journal
- Journal: an operation "to review" keeps the height of the other rows; the "To confirm" button is no longer cut off (the reconciliation date moves to its tooltip) and the badge beside the label is quieter
- Cockpit: the "End of cycle" tile, the "Period trend" curve and the pace guide now give the same balance for the end of the period, on the day before the pay. Before, the tile also counted the days after the pay up to the end of the month, the curve left out some past instalment purchases, and the guide could announce an end above €0 under a negative curve. The tile's window now details this balance line by line, down to the announced figure, and the curve's forecast still follows what is entered on the day it is recorded
- Cockpit: in "Le point", a per-day amount the AI wrote to the euro now follows the tile; the money-left tile also gives its percentage with planned income; and "Next Period Outlook" starts from the end-of-cycle balance, with its closing balance named as such. The money-left window also draws an even pace down to payday as a dotted line, to compare with the real curve.
- Cockpit, "Next Period Outlook": planned operations are counted on the real dates of the period (a yearly charge dated between payday and the end of the month was counted in no period); a planned transfer to another account of yours is no longer filed under fixed charges, the margin reads before these savings and the closing balance takes them into account; the income detail gives the expected pay and where it comes from (for example "same as January 2026"); the texts no longer mention seasonality when it is off, and the detail windows name the period
- Yearly envelopes: they start again from zero on January 1 everywhere. When the pay period starts in late December, the Cockpit, the accounts summary, the assistant and the alerts still counted last year until the January pay, and could wrongly report an envelope as exceeded.
- Journal and History: column widths are set by dragging the edge of a header (double-click to fit the content, "Reset widths" in "Columns"). The widths and the choice of columns are kept per profile and follow from one device to another, with widths of their own for each screen size. The Category column is also wider by default
- Cockpit, "End of cycle" window: each line says where its figure comes from. Upcoming income and expenses state that they are planned or recurring, on their date; everyday spending shows the usual pace per day and the total it gives until the end of the period. The text explains that this pace comes from past months and does not follow the spending of the current period
- Organisation mode: the runway in months is now computed from the average spending of the last months, no longer from the current month's alone (it looked too long early in the month); the "End of month" window now details its tile's balance line by line, with the same curve
- Cockpit: the detail-window curves over "3 months", "Quarter" and "Fiscal year", and the bars of the four past months, only went back 60 days; they now cover their whole span. In organisation mode, the "Budget committed" window opens on the fiscal year, and the ceiling is only drawn against the total of the same span
- Forecasts: a yearly, half-yearly or quarterly charge could be counted twice: on its real due date, and again in January when its month was not recorded (or in the recorded month when it was paid in another one). The "End of cycle" tile, the next-period card, the simulator and the assistant now place it in the month it is paid. The forecast balance of a period touching that month was too low by that amount
- Organisation mode: the "Compliance & Audit" tile never counted a missing receipt; it now counts the reconciled expenses without attachment over the last 60 days, on the chosen account
- Cockpit: the tooltip of the "End of cycle" tile announced another balance than the tile; "Le point" now says whether the actual balance is above or below the forecast, from the day after it is recorded
- Organisation mode: the curve of the "Budget committed" tile added up every reconciled expense of the account and did not end on the tile's figure. It now follows what the tile counts, each envelope over its own period, whatever the span shown
- Cockpit: in the weeks after the switch to winter time, the "30 days" and "3 months" curves stopped at the day before; they reach today again
- Organisation mode: when a group of envelopes had spent nothing yet but had planned operations, the "Budget committed" tile counted the planned amount instead. It now only counts what is spent to date, like its curve
- Budgets: an operation without a date (left by an old import) no longer breaks the envelopes screen; it is listed as planned, without a date
- Cockpit: when an account other than the main one is shown, the health badge now says "(main account)" for a negative left-to-live and for the overdraft risk, which always concern the main account; on the next-period card, the margin and the total spending now match the displayed lines to the cent
- Forecasts: with a few weeks of history that started at the end of a month, fixed charges without a recurrence were estimated too low (a rent seen only once counted for half); that barely started first month no longer counts as a full month
- Forecasts: a skipped occurrence of a recurring charge is no longer planned a second time in its month, in the forecasts and in the assistant's upcoming expenses. The recurrence wizard now creates the first occurrences in the months the charge is really paid
- Cockpit: with one account chosen, a transfer to or from another account of the profile no longer counts as spending or income in the averages, and a loan instalment counts as a fixed charge in every view. The money-left tile says when it speaks of the main account, its gauge no longer drops when income is planned, and the pace tile and its bars count the same expenses
- Cockpit: no more invented figure when there is nothing to compute from: the pace tile shows no average, the runway shows “—” until a first charge is recorded, and the forecast cards never show another account's figures while theirs are loading
- Organisation mode: the treasury tile counts the late unreconciled expenses and the receipts really expected; a budget overrun now shows on the “Budget committed” tile; the “Compliance & Audit” tile counts each cheque slip once and says when the option is off
- “Le point”: the next period follows the same dates and fixed charges as the forecast card, a late pay is named as such, and the AI paragraph is refreshed when the end-of-cycle balance or the spending changes noticeably

## [1.23.8] - 2026-12-30

- Purchases from a capture: an order that the bank debits item by item (one debit per seller or per parcel) is now recognised with Auto-Pilot. Each debit takes the name of its items and the category of the purchase, and the planned purchase no longer counts on top of them.

## [1.23.7] - 2026-12-29

- Security: third part of the review. A profile's PIN is now enforced in the last cases where it could still be bypassed, including while another profile is being deleted. Updating is recommended, especially when several people share the same Sesterix
- Balances: a refused transfer between profiles can no longer absorb a real bank operation, which then went missing from the balance. The operations hidden this way come back on their own after the update. A transfer still waiting for an answer is accepted when the bank confirms it. Refused or pending transfers also no longer appear in the monthly table, the CSV export and the assistant's figures
- Balances: a transfer between two accounts now keeps the bank lines of both accounts. It can no longer be counted twice, or go missing on one side, when the two lines arrive on different days or after an undo. A purchase no longer settles a transfer of the same amount, and two identical purchases on the same day are both counted. A skipped occurrence that the bank debits anyway is counted again, and correcting a wrongly linked transfer gives its line back to the other account
- Balances: a transfer typed by hand after the bank announced its debit no longer counts twice. At the first statement of an account, the imported history no longer counts twice when a transfer to that account was already confirmed, or when Auto-Pilot is off. Importing a second statement file no longer erases the lines of the first one that were waiting for an answer
- Balances: two transfers of the same amount, a few days apart in the same statement file, are now both counted. So is the same operation when it appears in the files of two accounts. A transfer keeps its two lines when someone else sends the same amount around the same day, or when a planned purchase had taken one of them
- Auto-Pilot: a bank operation that looks too little like a planned one to be linked to it now arrives in “To review”. Before, it stayed waiting in Accounts and Auto-Pilot did not say so. The button that reconciles all confirmed operations no longer settles these doubtful links, nor those with a different amount
- Transaction names: the suggested name now comes from the transactions already named, with no list of rules to maintain. The detail of a purchase (“Store - item”) no longer names the next one, and a name that comes back is kept. To change what follows, just rename the transaction. In Settings, the test bench shows where a name comes from and a short list keeps the exceptions
- Deleting a profile: nothing is erased while one of its files is still in use, and nothing is left behind afterwards. Deleting a profile also turns off Windows Hello for it
- Backups: when the database of one profile is damaged in a backup of all profiles, that profile keeps its current data and the others are restored. A backup of all profiles made by an earlier version opens without a restart, so does a restore point made before the update, and a damaged archive is refused before anything is replaced. A protected profile whose database is damaged can still be opened, to restore a backup into it. Restoring keeps the devices that receive notifications today, and is refused when the disk does not have enough room
- Bank vault: background statements count wrong master passwords like the unlock window does, and changing server erases the bank data kept by the device
- Excel statements: a workbook too large to be a statement is refused with a clear message instead of blocking the server
- Shared folder: a custom folder must be new, empty or already used by Sesterix, so that other files are never touched
- Private mode: amounts are now blurred everywhere, including in the setup wizard, when linking a bank, when importing and reviewing a statement, in the simulator, the history, the notifications and the assistant's replies. The setup wizard has its own button to turn it on from the first screen. A report printed or exported to PDF no longer has blurred charts
- Banks: Banque Populaire, Caisse d'Épargne, Société Générale, Crédit Coopératif, BTP Banque, Nef, HSBC Épargne Entreprise, Esalia and Suravenir can now be added. The form asks right away for what the bank requires (region, date of birth) instead of failing afterwards. The on-screen keypad of Banque Populaire and Caisse d'Épargne is recognised again. Four modules that cannot work are no longer offered
- First statement: Banque Populaire no longer stops after a few minutes of reading, which left the following accounts empty. Sesterix processes the first statement of a new profile much faster. When a bank does not give the whole history of an account, a notification says which one. Synchronising a bank whose accounts are not linked yet opens that choice instead of showing an error
- Incident report: it can be sent by email, from Settings or from a bank error. The message opens in the mail app, nothing is sent on its own. The report is already attached with Thunderbird on Windows and in the Android app; elsewhere it is copied, to be pasted into the message. Amounts, account numbers and quoted labels are now also masked in the part of the report that comes from the browser
- Auto-Pilot: similar transactions in “To review” (same merchant, cash withdrawals, cheques) now share one line, to confirm or correct in one go. After you correct a transaction, the Auto-Pilot offers the same name and category to the others, and you choose which ones. One undo reverts it all
- Transaction names: without AI, a cash withdrawal is recognised whatever the ATM, and takes the name and category already chosen for the other withdrawals. A cheque you wrote is named after its number
- Link a purchase: a capture without any date and with several parcels no longer fails. The purchase is then searched by its exact amount over the last 30 days
- Categories: deleting a category while moving its transactions to another one also works when one budget follows both, and the deleted category no longer comes back with the next statement
- Left to spend: a finished recurring operation (last instalment paid) is no longer deducted as if another instalment were coming
- Pay period: when the salary is late, the current period now continues until it arrives. The next one used to start on the planned day, in the Cockpit, the Journal and the budgets. A salary expected at the end of a month is still awaited during the first days of the next one. Until then, the planned expenses dated up to today are deducted from the left to spend
- Envelopes: Auto-Pilot no longer suggests lowering a limit after a few quiet months when spending over the year or in the current period justifies it. The suggestion now shows the amounts it is based on
- Windows app: the display size can now be changed, with a button in the header, Ctrl + scroll, Ctrl and + or -. Useful on a low-resolution screen. The choice is kept on this computer
- History: several transactions can be changed at once. Search, filter or sort, then “Select”, tick the transactions (or all of them), and give them the same category or the same name. Transfers keep their category, and one undo reverts it all. The list can now be sorted by date, description, type, category or amount, from the column headers or, on a phone, from the filters
- Statement with an SMS code: progress stays on screen once the code is entered, and a second click no longer starts another statement. With Auto-Pilot, operations are filed as in a usual statement, without opening the review window
- First statement: the whole history received from the bank is now used to create recurring entries. A debit still paid every month becomes recurring, a stopped subscription does not. Insurance, phone plans, loans and energy bills that come back keep their category, instead of going back to review as miscellaneous expenses
- Left to spend: if the main account chosen at setup was never used, the current account linked to the bank takes its place. Changing the main account now updates the figures immediately
- Pay: a salary received a few days early is recognised and counts for the right month. On a new profile without any known salary, the next pay date is no longer in the past at the end of the month
- Card holds (online consultation, fuel, hotel): when the bank debits less than the announced amount, the announced entry takes the actual amount instead of counting a second expense. Linking the two by hand leaves only one
- Banks: a savings account, cooperative shares or a mortgage are no longer created as current accounts
- Operation form: a fixed charge without recurrence keeps its category when edited. An extra space no longer creates a second category with the same name
- Dark theme: the green used for income is brighter and grey text is darker, so both stand out from white on every screen. Reconciled entries are easier to spot in the Journal
- Statement review: a planned entry linked to a bank line of a different amount takes the bank amount, or the one chosen in the link window, with the chosen name. It used to keep the planned amount, so the reconciled balance drifted from the bank's. On a phone, the link window now opens in front of the review
- Statement files without Auto-Pilot: a transfer whose two sides come from the files of two accounts now counts on both. The second side used to be marked "reconciled" without adding anything to its account. Importing the second file again repairs transfers already affected. File lines already read online stay recognised when the review opens, instead of being offered as new. A purchase present only in a file is no longer mistaken for another one of the same amount read online outside the days that file covers
- Balances: at the first statement of an account, a transfer recognised on the other account and not linked yet no longer skews the opening balance. A transfer between two accounts read in the same statement is formed even when a purchase of the same amount is planned; its debit could stay in "To review", not reconciled
- Banks: adding or testing a bank no longer fails with an internal error when its module update does not go through
- Recurrences: a monthly recurrence on the 29th, 30th or 31st returns to its day after a shorter month instead of staying on the 28th. The Recurrences page shows a recurrence's category even when it is of another type
- Display: the last statement time and the times on the Actions page use local time. In private mode, the large Cockpit figure can no longer be read through the blur. Simulator texts and the PIN help text fixed

## [1.23.3] - 2026-12-22

- Security: second part of the review. Text that comes from outside (bank labels, statement files, receipts, assistant replies) can no longer block the server, load an image from another site or imitate a card of the assistant. Another website open in the browser can no longer start a bank statement
- Bank connections: deleting a connection, resetting the vault or deleting a profile also erases the bank session and the copy of the last statement. Locking the vault locks it for every device of the profile. The bank previews kept by the browser are erased when a profile with a PIN is locked
- Balances: a transfer between profiles that you refused no longer counts in the balance of the account it was meant for
- Assistant: when it names an operation that does not exist, a confirmed correction or deletion only goes through if a single operation has exactly that amount and label
- Backups: a damaged backup is refused before anything is replaced. « Clear the database » and the deletion of a profile also erase the copies of bank statements and the restore points
- Imported files are limited to 25 MB
- Android: the app's data is no longer included in Google backups. The server window keeps `https://` on a custom port, and changing server asks for the PIN again

## [1.23.2] - 2026-12-22

- Windows: importing a statement file (CSV, Excel…) and exporting to CSV work again. A component they need was missing from the installer, and they ended in an error; the installer is now checked with a real import and export before each release. The Docker version was not affected

## [1.23.1] - 2026-12-22

- Security: a profile's PIN is now enforced in several cases where it could be bypassed, including from another profile without a PIN. Updating is recommended, especially when several people share the same Sesterix
- Backups: restoring a backup of all profiles only touches the files of the profiles it lists, and an automatic backup made before a profile had a PIN can no longer be downloaded from another profile
- PIN: changing the PIN or the recovery code also renews the backup key, so the old ones no longer open new backups. Earlier backups still open with the new PIN
- Diagnostic report: each profile only sees its own lines, and bank labels, names and account numbers are masked before the report is shared
- Browser access: only the page served by Sesterix itself and its apps can read or change data; other sites on the local network or on Tailscale are refused. Behind a reverse proxy that changes the address, add yours to `SESTERIX_ALLOWED_HOSTS`

## [1.23.0] - 2026-12-22

- Assistant: a screenshot of an online order, an invoice or a shop receipt can now be attached to a message (paperclip button, paste or drag and drop, up to 4 images). The assistant reads the shop, the items and their prices with an Ollama model that can read images, checks that the items add up to the total shown, and finds the matching card payment by its exact amount, parcel by parcel. Order lists that show only each order's total (such as Amazon's « Your orders » page on a computer) are searched by that total. Each purchase becomes a card with a label suggested from the items, editable in place, and a category chosen in the usual picker. The suggested category follows your habits: the one already given to the payment when it is specific, otherwise the one of your similar purchases, otherwise the one you use most for that shop. Keeping the current label also keeps the current category, still editable. A checkbox lets you leave a purchase out, and a single button, « Apply all », updates every included purchase and attaches the screenshot when attachments are on. When several payments match, the card lets you pick the right one; nothing changes before you click, and « Undo » restores all the payments at once. The bank label is kept for reconciliation
- Assistant: purchase screenshots can also be read without AI. Their text is read on the device itself (built-in text recognition, nothing sent elsewhere), and Sesterix finds the orders, totals and dates in it. This works with the AI off or with a model that cannot read images; item names may then be approximate, so the card keeps the current label by default. With an image model, the text read on the device helps it copy amounts and dates exactly. When no delivery date can be read, the payment is searched up to today
- Purchase screenshots: no need to go through the assistant any more. « Link a purchase » in the Journal toolbar opens a window where you choose, drop or paste (Ctrl+V, for example right after the Windows Snipping Tool) up to 4 screenshots; an image dropped or pasted straight onto the Journal opens it too. On phones, the new « Add » button in the middle of the bottom bar offers « Link a purchase », « New operation » and « Import a statement ». On Android, Sesterix shows up in other apps' « Share » menu: a screenshot shared from a shop's app or the gallery opens straight in « Link a purchase ». The cards are the same as in the assistant, with or without AI, and the exchange is kept in a « Purchases of … » conversation. Payment lists, such as PayPal activity where each purchase reads « -9,99 € », are now recognised
- New transaction from a screenshot: in “Add”, “Fill in from a screenshot” (or Ctrl+V) reads a receipt, invoice or order and fills in the label, amount, date, category and attachment. The account is the one usually used for that shop, otherwise it is left to choose. Nothing is created until “Save”. In “Link a purchase” and in the assistant, a purchase with no debit found offers “Create the transaction”. If the debit already exists, the purchase is offered for linking instead of being entered twice, and the next statement finds the created transaction up to 15 days after the order, even when the bank shows a completely different label
- Photo of a receipt: on phone, “Add” then “Photograph a receipt” opens the camera and fills in the transaction, for example from a restaurant bill. “Take a photo” is also offered in “Link a purchase”. Photos are straightened even when the device got their direction wrong, made lighter and stripped of the place they were taken. Without AI, the total of a bill is now the amount paid, not the total before tax
- Purchase screenshots: the image is attached to the transaction when the “Attachments” option is on. Otherwise a link offers to keep it and turns the option on; nothing changes without that click
- Journal and History: operations can be grouped by category, like an inbox grouped by sender. Each group shows its operation count and total and folds with a click, and its text is greyed out once everything in it is reconciled; « Collapse all » or « Expand all » becomes the default state. Groups follow the alphabet, or put those with something left to reconcile first. Grouping and order are remembered separately for the Journal and the History
- Journal and History: « Unreconciled before payday » is now remembered, separately for each page. In the Journal it applies to the current pay period only, so past periods no longer look empty
- On a computer, the buttons at the top of every page now share the same height, and icons no longer touch their label. On phones, the bottom bar icons are centred in their frame
- Journal and History: the filter bar now fits on one line on a computer and takes less room on phones. The switches (attachments, unreconciled before payday, grouping) moved into a « Display » menu, whose badge shows how many change what is listed
- Organization mode: the Journal period is chosen from a list (this month, last month, last 3 or 6 months, this year, or custom dates) instead of two date fields; « This year » moves to the new year on its own
- Organization mode: an unreconciled operation dated after the chosen period no longer shows in the Journal. Older unreconciled operations stay visible so none is forgotten, unless « Overdue reconciliations » is turned off in « Display »
- Internal transfers: when two transfers of the same amount go from the same account to the same account a few days apart, the second one is now counted on both sides, even when it arrives in a later statement. Until now it could stay a simple expense and be missing from the receiving account, whose balance was then too low. A transfer already affected is completed at the next statement if the bank still sends its lines
- Bank statements: when the bank later changes the label or the date (by up to 3 days) of a line already read, Sesterix recognises it and no longer counts it a second time, for an expense as well as for an internal transfer
- Bank statements: when the bank refuses the login, the message no longer only mentions a wrong password. It points out that some banks, such as Crédit Agricole, ask for strong authentication again every 90 to 180 days on their site and refuse statements until it is done. It suggests logging in once on the bank's site or app, then starting a single statement, as several refusals in a row can block access
- Assistant: with a model that thinks before each lookup, its reasoning no longer spills into the answer, on screen or in the saved conversation. Answers already saved this way stay as they are. The « Thinking phase » panel now shows every thinking passage, not only the first one
- English interface: punctuation and units now follow English usage ("Total: €12", "43%", "€29.76/d" instead of "Total : 12 €", "43 %", "/j"). The Cockpit's money left until payday is now called "Left to spend" everywhere, and "The point" is now "Where you stand".

## [1.22.0] - 2026-12-20

- Assistant: when money is tight until payday, it no longer advises lowering or raising your budget envelopes, which changes nothing to what is left. It asks whether expenses are planned before payday that would go beyond what is left to live, helps sort what can wait or cost less, and, for what cannot be avoided, points to your savings and offers to prepare a transfer. It also says when the period should end below zero at your usual spending pace, as the Cockpit shows, and no longer calls an envelope overspent while it is still under its limit. It talks about envelopes when you mention them, or in a budget review when one is over or under used period after period
- Assistant: the clickable badges in its answers now point to what the answer is really about. A mention of « home insurance » opens the matching recurring payment instead of an « Insurance » category, an ordinary word written in lowercase no longer becomes a badge, and only items the assistant actually read for its answer are badged
- Assistant: in the window that opens from a badge, a long button label now stays inside its button on phones and narrow windows

## [1.21.2] - 2026-12-19

- Windows app: updates now come from a new update file. Copies older than 1.21.0, which still use the previous update key, will soon be able to update on their own again, without downloading the installer by hand
- Windows app: when an update fails (for example a download that cannot be checked), the app keeps working. Until now it showed « Erreur de chargement » until it was closed and reopened

## [1.21.1] - 2026-12-18

- Phone access (Windows app): the connection from the phone is not encrypted, so the bank vault can no longer be opened and banks can no longer be added from the phone. A message explains it before anything is typed: this is done on the PC. Once the vault is open on the PC, a paired phone can start a statement (« Synchronize », « Fetch online » or a request to the assistant) without typing anything. A paired phone now stays paired for 90 days after its last visit, renewed on each use, instead of 400 days; phones already paired stay paired. Each phone in the list gets « Pair again », which cancels its old pairing and shows a new code
- Docker: on a phone reaching the server over plain HTTP, a warning asks for confirmation before the master password or bank logins are typed (they would travel in clear unless through a VPN such as Tailscale); nothing is refused. Behind an HTTPS proxy, the image now passes the « https » it receives on to Sesterix, so no warning shows

## [1.21.0] - 2026-12-18

- Security (Windows app): updates are now signed with a new key, protected by a password. The next update is still accepted by every installed copy; please install it when offered, because a copy that skips it will have to download the following version by hand from the GitHub releases
- Security: another website open in the same browser can no longer make Sesterix act on its own (for example restore a backup or reset the bank vault on a profile without a PIN)
- Security: attachments other than images and PDF files are now downloaded instead of opened inside Sesterix, so a booby-trapped file imported with a statement cannot run anything
- CSV export: a label starting with =, +, - or @ no longer becomes a live formula in Excel or LibreOffice; re-importing the export gives the same labels back
- Security: the component that cleans the assistant's answers is updated, and the Windows app gets the latest fixes of its secure-connection components
- Security: after 5 wrong PINs the wait now grows: 5 minutes, then 30 minutes, then 24 hours, so a 4-digit PIN can no longer be guessed in a few days. Choosing a PIN shows a tip when it has fewer than 6 digits
- Bank vault: the master password gets the same limit on wrong attempts, and the vault stays open for 30 days at most
- Assistant: it no longer saves or forgets a fact on its own. It proposes it on a card that you confirm, so a booby-trapped bank label cannot slip lasting advice into its memory. Text from your data (labels, notes, bank texts) is treated as data, never as instructions
- Assistant: a link in an answer no longer replaces the Sesterix window. It asks for confirmation, then opens in your browser; forms and styles written in an answer are removed
- Docker: the image includes the latest Debian security fixes and the engine no longer runs as root. On first start, the data folder is handed over to the engine's account automatically; PUID and PGID choose other ids (for example 99 and 100 on Unraid). The documentation explains what « no PIN » means on a network and how to reach Sesterix safely from outside

## [1.20.1] - 2026-12-18

- Cockpit and Budgets: tapping the pill that shows how much an amount changed now tells when the amount really moved (the statement fetched in the background, the operation saved, the Auto-Pilot adjustment), instead of the moment it was first seen on screen
- Phone: in organisation mode, the Cockpit's « Reserve (Runway) » title no longer slides under its gauge and the « Books up to date » badge stays inside its tile. On narrow phones, « + Account » stays on screen on the Accounts page, the auto-statement interval stays readable, tile amounts fit their card, the theme choice no longer overlaps « Same as device », and the Auto-Pilot button shows its state in full

## [1.20.0] - 2026-12-17

- Windows app: new « Phone access » setting (off by default) to open Sesterix in the phone's browser on the home Wi-Fi, while the PC is on. Each phone is paired once by scanning a QR code or typing a 6-digit code shown on the PC, and can be removed from the list at any time. Only paired phones on the home network get in; the settings stay on the PC. The installer adds a Windows firewall rule limited to private networks and the local network. Sesterix opens to the phone only while the PC's network is set to « Private » in Windows, and closes again as soon as it is not (a café or hotel Wi-Fi stays shut); turning the setting on or off applies at once, without restarting. If a Windows firewall rule blocks the phone (for example after « Cancel » in Windows' own firewall window), the card says so and offers « Repair ».
- Windows app and Docker image: a new installation no longer shows the old OmniBank name anywhere. Data goes to `%APPDATA%\Sesterix` (`C:\ProgramData\Sesterix` in shared mode), the database is `sesterix.db`, and the programs are `Sesterix.exe` and its engine `sesterix-moteur.exe`, shown as « Sesterix (moteur) » in the Task Manager and the Windows firewall. An installation made under the old name keeps its folders and database where they are, with nothing moved, and keeps its settings, Windows Hello, start with Windows and pending sync reviews. Backups now hold `sesterix.db`; older backups still restore. Docker: `SESTERIX_PASSWORD`, `SESTERIX_USER`, `SESTERIX_ALLOWED_HOSTS` and `SESTERIX_BIND_IP` replace the `OMNIBANK_…` variables, which keep working.

## [1.19.0] - 2026-12-17

- Windows app: closing the window now keeps Sesterix running near the clock, so bank sync and Auto-Pilot carry on; « Quit Sesterix » in its icon menu stops it. New Settings option to start Sesterix with Windows, straight near the clock. Launching Sesterix again brings back the open window instead of starting a second copy, and updates are now also looked for once a day.
- Cockpit and Budgets: when an amount has changed since you last saw it (a statement fetched in the background, an Auto-Pilot adjustment, an operation you just saved), it glides from the old figure to the new one, lit in your accent colour, a moment after it comes into view (and only once nothing covers it). A small pill next to its title then shows the change (« ↓ 44.25 € ») for 24 hours, or until the next change; tap it to see when the amount moved. A change that happened while the app was closed, or on a page you had not opened yet, waits until you see it. Changes under 1 € are left out, and a new pay cycle starts without one.
- Security (Docker image): attachments are now served by the app itself, so a profile's PIN also protects them. Until now the built-in web server handed them out directly, without the PIN check, to anyone who knew a file's exact address. The attachments of profiles other than the main one, which could not be opened in the Docker image, open again.
- Auto-Pilot: validating a bank-announced debit whose amount differs from the forecast now applies the bank amount straight away, instead of waiting for the debit. The review card, and the review window opened from the Journal, show that bank amount in large, with the forecast amount below it
- Bank sync: an account's first statement now brings in all the history the bank provides, instead of only the last 30 days. An account already connected that never received an operation from its bank gets it at its next statement
- Bank connection: the spinning arrows shown while connecting to a bank now turn the way they point
- Setup wizard: finishing it with a bank connection now opens the Cockpit, like the other ways in, instead of the Accounts page
- Organisation mode: the internal user (e.g. treasurer) now shows in the header right after the setup wizard, without reloading the page, and follows a rename or deactivation made in Settings
- Phone notifications: tapping one now opens the page it is about instead of the notification list: a new statement with operations to check opens Auto-Pilot « To check » (otherwise the Cockpit), a failed statement opens Accounts, a budget alert Budgets, a new summary the Summary page
- Recurrences (computer): the yearly occurrences panel is now the same list as on the phone (date, status, amount), spread over 2 to 4 columns depending on the width, with no inner scrollbar. Clicking an occurrence opens its card (date, amount, apply to the following ones, skip, match, confirm, restore the forecast, open the transaction). The series actions are labelled at the bottom (Edit series, Close, Delete) next to the year summary. Weekly series are grouped by month

## [1.18.0] - 2026-12-16

- Windows app: the bank vault can open with Windows Hello (fingerprint, face or Windows PIN) instead of the master password. After an unlock with the password, tick « Use Windows Hello next time »; the password is then kept encrypted by a Windows Hello key held in the computer's security chip, and can only be read back through Windows Hello. It can be turned off from the unlock window, and resetting the vault removes it. The web and mobile apps are unchanged.
- Assistant: in the « Optimizer (Bills & Fees) » role it can now prepare a change to an envelope (limit, yearly period). A validation card filled in after an answer is checked against that answer and left out when it does not match (an envelope « created » under the name of an existing one, an amount the answer never gave). Totals over searched operations come from the app instead of being added up by the model, so a year's spending in a category is right.

## [1.17.0] - 2026-12-16

- OmniBank becomes Sesterix: new name and new icon (a graphite coin with a silver and gold S) on the web, Windows, Android and iOS. Your settings, data, backups and server connections stay as they are. The project now lives at github.com/Aschefr/Sesterix (old links redirect) and the Docker image is `aschefr/sesterix`; the old `aschefr/omnibank-local` image gets the same versions until the end of March 2027 and explains how to switch (just replace the image name; the data volume and port stay the same). The Windows app keeps updating itself.
- New look: a graphite dark theme and a warm light theme, with the profile colour as accent. On desktop, a menu on the left; on phones, tabs at the bottom (Cockpit, Ledger, Auto-Pilot, More). Windows, fields, buttons and line icons follow one style everywhere, without capitals or loud colours.
- Phones: windows open as full pages with their buttons at the bottom, and the statement review becomes a page laid out like the Ledger. Ledger, History and Recurrences are more compact, with the reconciliation state in a small pill. Pulling down refreshes the page, Android back and the iOS swipe close what is open first, and the layout holds with enlarged system text. In the Ledger and History cards the label stands out (larger, semi-bold) and the category steps back; « More » puts Budgets, Summary and Accounts under « Pages » and lists the tools in the same order as the desktop menu.
- Cockpit: « Left to live » shown large, a « To do » card, tiles and an « Envelopes » card. One end-of-cycle balance (the eve of pay, everyday spending included), the same pay cycle as Budgets and the Ledger, and the same « left to live » per day everywhere. The Cadence tile shows a small needle gauge, and a late or pending-skip link opens Recurrences with only the recurrences concerned, all highlighted together, until « Show all ».
- More realistic forecasts (Cockpit, Simulator, assistant): the pay expected for a month is the one received in the same month last year, so a 13th month or a bonus is only expected in the month it usually comes; usual non-pay income counts for 50 % of its average (adjustable in the Simulator). The pay day is now set in Settings → General.
- Assistant: its figures are the app's (pay cycle, forecasts, envelopes, piggy banks), every role sees the same data, and it looks things up less but better. Its answers are more honest: it checks your data before stating something, reminds you that nothing changes until you confirm, and no longer shows technical identifiers. What it remembers is dated and can carry an end date, and it answers in the interface language.
- Reconciliation and Auto-Pilot: a bank line whose amount differs from its forecast gets a real confidence score, and the decision log says why each link was made. Fewer wrong links: stores that sell everything, amounts far apart, two forecasts with the same amount, two payees with the same bank label. A forecast unlinked by hand is no longer offered again, Auto-Pilot on standby no longer links changed amounts, and « To review » gains « Validate all N » and « Unlink ».
- Statement import: importing one month after another no longer drops the new month's salary, rent and subscriptions, and when two lines can take the same forecast, the one closest in amount gets it.
- Recurrences: the edit window is reorganised and gains « Months with a payment » (no forecast in months switched off, handy for a tax paid over ten months). A change « for the following ones » no longer touches months already reconciled, and undoing it restores each instalment as it was. The Delete button works again, and searching by amount also finds past amounts.
- Organisation mode: the Cockpit curves start from the real balance, the « End of month » tile always shows a figure, the detail sheets follow the interface language, the periodic report setting shows without AI, and the Simulator adapts whatever its mode. The mode switch says that it needs a licence key.
- System notifications (mobile apps and HTTPS browsers): neutral alerts for statements, 2FA requests, failures, budgets and reports, with no amount or account name. On Android they keep coming after the app is swiped away, and the notifications card says when background data is blocked.
- Remote server: the mobile app accepts Cloudflare Access service tokens, and the web app reconnects by itself when the proxy session expires.
- Setup wizard: the licence window opens in front of it, back returns to the previous step, the PIN, pay day and Auto-Pilot are shown as saved, the demo is removed as soon as another choice is made, and the first page fits on a phone.
- Mobile apps: the offline demo mode shows a full data set, a link to the privacy policy appears on the server screen and in the menu, and suggestion lists are readable on Android.
- Other fixes: each account's colour is back in Summary and the statement review, Escape closes the transaction window, copying the recovery code works in every browser, Auto-Pilot shows expenses with a minus sign, and on phones the recurrence reached from a link is highlighted as a whole card rather than text by text, and the bank vault refuses a wrong master password even for a disabled bank connection, and creating a category from the statement review works again (its name window opened behind the review), and on phones « Clear archives » only shows in the Archives tab.

## [1.16.1] - 2026-12-07

- When the vault is unlocked and the bank asks for an approval in its app, the background statement now waits for that request instead of dropping it, so a single approval on the phone is enough. While a statement is running, the approval button no longer starts a second one.
- The incident report no longer shows account names from the bank or amounts in euros.
- The locate button in the Auto-Pilot journal highlights the operation in the history again. The highlight had stopped showing in every browser. The same fix brings back the budget section flash and the glow on statement fields updated by the AI.
- For stores that sell everything (Amazon, Carrefour, Fnac…), "Memorize this rule" is now unticked when an operation is corrected, with a warning: a rule would give the same name and category to every future purchase there. It can still be ticked.
- An operation no longer joins a recurring expense on the merchant name alone: the amount must also be close. A €49 purchase from a company no longer joins its €2.99 storage subscription, and price rises are still followed.

## [1.16.0] - 2026-12-06

- The whole interface was rebuilt on a new technical base (React and TypeScript), with the same screens, the same figures and the same features. Thanks to holblin for this work.
- After adding a bank or refreshing its account list, the first statement reuses the approval just given on the phone instead of asking for a second one.
- In the assistant chat, the conversation no longer jumps when a reply ends: earlier replies keep their follow-up suggestions while a new reply is written, and the view stays at the bottom. On phones, the keyboard no longer opens again by itself when a reply ends.
- The incident report (Settings > Diagnostics) now includes the journal of the last bank synchronisations, with each approval or code request from the bank. These lines are no longer pushed out by the rest of the application, so the report can be copied after the sync.
- Restoring a backup now locks the bank vault, which opens again with the master password of the restored data. The vault no longer appears unlocked with the previous password.
- A payment already filed by mistake in a recurring expense (such as a PayPal purchase in the internet box subscription of the same amount) no longer pulls the next payment with the same name into it.
- Auto-Pilot no longer records a one-off bank line as a fixed expense. A line in a fixed-expense category (such as Subscriptions for an Apple purchase) that matches no recurrence is recorded as a variable expense to check, so the editor no longer opens without its category.
- Choosing a language during setup now updates both language menus. Escape closes the desktop language menu and returns focus to its button.
- Pressing Escape in the navigation overflow menu returns keyboard focus to More.
- Chat now disables the bank-sync button while the vault unlocks, preventing repeated taps from opening the prompt twice.
- Journal and All Operations cards open the editor when tapped on mobile. Budget, attachment and reconciliation controls work independently and support keyboard activation.
- Organization members can use the keyboard to switch users or sign in. Repeated activation during sign-in selects the user once.
- The CSV import wizard keeps the attachment option available when it refreshes the transaction summary.
- The profile emoji picker stays within the edit dialog on narrow screens.
- CSV import review now preserves a closing statement balance of zero.
- Bulk bank account linking keeps your selections available to retry if saving fails.
- Recurring expenses keep the selected calendar day in time zones west of UTC.
- Opening Accounts now waits for the account balances before displaying totals.
- Bookmark a screen or return to it using the browser’s Back and Forward buttons.
- On phones, the What's new window no longer runs off the screen and its close button sits in the corner. Auto-Pilot no longer shows an empty box when no bank is connected. The bank synchronisation title and category names look as they did before. The profile switching screen is centred again, with its loading indicator.

## [1.15.0] - 2026-12-03

### Added & Improved
- **No licence activation in the Android app 📱**: The Android app no longer offers to enter a licence key or read the licence contract: the "Organisation Mode and licence" card, the Organisation Mode option of the setup wizard and the licence notices are gone from it, and the AI assistant no longer talks about licence keys there. Personal mode is unchanged; on Windows and with Docker, Organisation Mode works as before.
- **Post-quantum encryption for backups of PIN-protected profiles 🛡️**: In a global backup, a PIN-protected profile is now encrypted with X25519 combined with ML-KEM-768, the NIST post-quantum standard: a backup copied today stays unreadable even if a quantum computer one day breaks X25519. New PIN-protected profiles get it at once; an existing one gets it the next time its recovery code is regenerated or its PIN is changed. Older backups stay readable. A backup made with this version cannot be restored by an older version of OmniBank.

### Fixed & Ergonomics
- **AI category suggestion in the operation form 🏷️**: The "AI" button only suggests categories of the operation's own type (variable or fixed expense). When the suggested name already exists under another type, the form offers to create a variant such as "Subscriptions (Variables)" instead of a dead-end message showing the internal type name.
- **Sharp app icon on Windows 🖼️**: The Windows taskbar showed a blurry OmniBank icon, enlarged from its 16-pixel version. The window now uses the 256-pixel icon.

## [1.14.0] - 2026-12-02

### Added & Improved
- **The Auto-Pilot is the master switch of automations 🧭**: On standby, nothing runs on its own any more, even boxes ticked in the Journal, Recurrences, Budgets or Categories windows; they are kept for the next activation. Active, it runs only the ticked boxes: an operation automation unticked by hand is now respected, and an automation never set counts as off, as the window shows it. Fetching statements in the background and envelope suggestions stay outside the switch. On update, every profile keeps what was really running.
- **One name for the Auto-Pilot everywhere 🏷️**: The buttons of the Journal, Recurrences, Budgets and Categories now read "Auto-Pilot" and open "Auto-Pilot · Operations and statements / Recurrences / Envelopes / Categories". Each automation has the same name in these windows, the Control Center and the setup wizard. A bar at the top of each window says whether the Auto-Pilot is active; on standby, the boxes are greyed and a button activates it. The Control Center counts the 12 automations under the switch and shows the 3 that are always on in their own group.

### Fixed & Ergonomics
- **A monthly recurrence that stopped is closed after three skipped payments 🔚**: The payment of the current month, not yet due to be skipped, kept the series open for ever. Only payments that can already be judged (debited, skipped, or past their skip delay) now count.
- **A PayPal payment no longer takes a recurrence's planned payment on amount and date alone 💳**: A label naming only PayPal (or Stripe, SumUp, Lydia, Klarna) can be any merchant. A PayPal purchase of the same amount, a few days before a subscription's debit, was linked to it (flagged for review). It now goes to the transactions to review, where that planned payment is still suggested. A recurrence actually paid by PayPal keeps being reconciled, and a transaction entered by hand still waits for its PayPal debit.
- **AI Chat on a phone: the input box no longer slips under the tab bar 📱**: The bottom of the chat, with the input box, is now above the bottom tab bar.

## [1.13.0] - 2026-11-30

### Added & Improved
- **The Journal on the same pay period as the Cockpit 🗓️**: The Journal's period now runs from payday to the day before the next one, like the Cockpit and Budgets. The salary that opens the period sits at the top of the current period, upcoming operations stop at its end, and the period bar gives its end date next to the next pay date. A late salary extends the current period, as on the Cockpit; a period closed by hand still starts the day after the close.
- **The AI assistant spots new debits and plan changes 🤖**: The search for subscriptions and anomalies now starts from actual debits only, no longer from every expense grouped by name or from unpaid planned payments. It flags a new regular debit from its second occurrence, a charge that no longer goes through, what seems to replace it (a change of bank fee plan, for example), and regular debits that have no recurrence yet. The chips under an answer no longer jump to the year of a quoted label ("Taxes 2025").
- **Up-to-date documentation 📖**: Every page now covers versions 1.4 to 1.13 (the Cockpit point, the Summary charts, recurrences, the Auto-Pilot journal and its restore points…), with new screenshots taken on an invented demonstration profile.

### Fixed & Ergonomics
- **The Auto-Pilot no longer links a debit on amount alone 🔗**: A purchase announced by the bank (a €12.49 Amazon purchase, for example) could take the payment of an unrelated recurrence, such as the bank's €12.50 account fee, when the label had nothing in common with it. A label only ever reconciled for other expenses is no longer enough; a transaction entered by hand still waits for its debit. Two purchases from the same merchant on the same day are no longer marked "possible duplicate". In the transactions to review, a PayPal payment or a purchase from a store that sells everything is no longer offered a planned payment of an unrelated amount.
- **The point's paragraph follows the money-left tile 🧭**: Written by the AI, it is rewritten only when the situation clearly changes; in between, it quoted the money left and the per-day figure from when it was written, which differed from the tile after a few expenses. These two figures are now the current ones, with no new AI call.
- **The point no longer presents a total as the cause of an opposite change 📝**: When the rise of a quoted charge went against the fixed-costs total, the sentence linked them with ":". The total now comes in a separate sentence.
- **Ollama off: a clear message in Settings 🔌**: The model list returned a 500 error when Ollama did not answer; it now says it is unreachable.

## [1.12.0] - 2026-11-29

### Added & Improved
- **"Remove from series" 🔗**: A reconciled transaction filed under a recurrence by mistake (a purchase of the same amount as a subscription, for example) can now leave it, from its edit form. It stays recorded, as a variable expense if it was a fixed cost; the other payments of the series do not change, and Undo puts it back.
- **Automatic filing shown in the Auto-Pilot journal 🧾**: When the Auto-Pilot files a reconciled transaction under an existing recurrence (same merchant, same amount), the journal now shows it as "Filed under a recurrence", with the recurrence's name. Undo takes the transaction out, and it is not filed there again. Before, this happened without any trace.
- **A Cockpit ready in advance ⚡**: The background cycle now prepares what the Cockpit displays (balances, outlook, period tracking, the point) whenever it is no longer ready, and renews it shortly before it expires. Opening the Cockpit no longer recomputes everything, so the tiles appear together instead of one after the other. While the point is still being computed, its place is already taken, so the cards below no longer jump.

### Fixed & Ergonomics
- **Planned payments follow a recurrence's new amount 🔁**: When a recurrence's amount changed by recording a payment by hand, through the new year wizard or through the assistant, its upcoming planned payments kept the old amount, sometimes for months. They now take the new amount; a planned payment set by hand to another amount, skipped, or already linked to a payment announced by the bank keeps its own.

## [1.11.1] - 2026-11-29

### Fixed & Ergonomics
- **"Next Period Outlook" on the Cockpit 🔮**: In personal mode, the card showed the next calendar month. With pay on the 25th, the current period (25 Nov - 24 Dec) is mostly December, so the card was describing the current period. It now projects the month covering most days of the next pay period (January in this example), shows the period's dates in its badge and the projected month in a tooltip; the "Projected" bar of its detail sheets shows the same month. Organisation mode, and a profile without a known pay cycle, keep "Next Month Outlook".

## [1.11.0] - 2026-11-29

### Added & Improved
- **The point, at the top of the Cockpit 🧭**: A few sentences sum up the current pay period under the gauges: the money left to live on and per day, what changes from last period (a quarterly, half-yearly or yearly payment falling due, the price of a fixed cost going up or down, a new fixed cost), then what needs attention (a payment not through yet, a cash dip, everyday spending above usual, a large payment due within 45 days). In the last days of a period, it tells what the next one holds: some saving effort needed, or all is fine. A month that usually costs more, like December, tempers a high budget early in the period. "Show details" lists one line per fact; a line about a recurring payment opens Recurrences on that recurrence, unfolded, with a Back button to the Cockpit. With the AI assistant set up, a short paragraph connects the facts, rewritten only when the situation changes, and "Dig deeper with AI" opens a conversation that starts from the point. Without AI, the computed sentences are shown. It replaces the periodic AI reports in personal mode; in Organisation mode, the periodic report is still sent as a notification, built from the same facts, with or without AI.
- **A tidier Cockpit 🎛️**: The three gauges come first, then the point, then three cards aligned with the gauges (balance or net worth, end of cycle, to reconcile), then the period tracking and next month's outlook. The Auto-Pilot card is gone; its state stays in the Auto-Pilot button at the top. Every block has the same width and the same spacing, on computer, tablet and phone.
- **Spending breakdown as ranked bars 📊**: In the Summary charts, spending by category now shows as bars sorted by amount, every category included ("Show the n categories"), with a "Bars | Ring" switch kept per profile. Bars and ring share the same 12 colours; smaller categories are grey like "Other".
- **Trends join the Summary charts 📈**: "Balance over time" (with "Compare with previous years" for periods up to a year) and "Averages and pace" (month, week, day, hour) now sit in the Summary charts and follow its period, accounts and reconciled filter. Two periods were added: "This month" and "All history". The separate Trends page is gone. On "All accounts", the balance leaves loans aside (a note says so); a loan you tick still counts.
- **Money in and out for a filtered account 🔁**: With accounts selected in the Summary, the monthly chart becomes "Money in and out per month", with transfers stacked in a paler shade, and the transfer table shows their direction (+ received, − sent) with a signed total. A transfer between two selected accounts counts in neither.
- **New charts in the PDF export 🖨️**: The breakdown follows your Bars or Ring choice, with 12 colours and an "Other (n)" that names the grouped categories. The monthly chart stacks transfers when accounts are filtered. Two new sections, "Balance over time" and "Averages and pace", are on in the Personal preset and off in the others.

### Fixed & Ergonomics
- **Undoing an Auto-Pilot link no longer loses the bank line 🔗**: Undoing a link between a bank line and a forecast freed the line without showing it anywhere: it only came back with the next statement. It now arrives in "Transactions to review" right away, without offering the refused forecast again, and the message says which line is waiting. Under an undone decision, the journal shows when it was undone and what became of the line (in review, saved under a name from the review or the statement, deleted, or free until the next statement), with "Show transaction"; the detail lists "What followed".
- **Even spacing in the Summary charts 📐**: The cards are 16 px apart at every screen width; on wide screens the breakdown and the monthly chart end at the same height, the chart growing to fill the space instead of leaving a gap.

## [1.10.0] - 2026-11-27

### Added & Improved
- **Charts in the Summary 🥧**: A new "Tables | Charts" switch at the top of the Summary shows your spending broken down by category in a ring, and your income and spending month by month in bars. They follow the same filters as the tables (period, accounts, reconciled status). Hover or tap a part of the ring or a month to read its amounts; the smallest categories are grouped under "Other", which opens to list them. The tables stay the default display, and your choice is kept for each profile. Privacy mode blurs the amounts here too.

### Fixed & Ergonomics
- **An internal transfer joined in one statement shows as a linked transfer in the Auto-Pilot journal 🔁**: Its two sides showed as "Entry created" with the score of each side's automatic category (0 % and 50 %), which meant nothing once they formed one transfer. They now show as "Transfer linked", without a score, with the amount in neutral colour like any transfer.
- **A second transfer of the same amount between the same accounts is no longer lost 🔁**: When you moved the same amount again less than two weeks after a first transfer (200 € to the savings account on the 3rd, then 200 € again on the 12th), both sides of the second one were taken for duplicates of the first: nothing was saved, nothing waited for review, and both balances no longer matched the bank. The second transfer is now saved and joined like any other. If it already went missing, the next statement after the update adds it.
- **A PayPal purchase no longer takes the place of a direct debit of the same amount 💳**: When a purchase paid with PayPal had once been attached to a recurring charge of the same amount (a 39.99 € plugin in the internet subscription), every later PayPal payment of that amount was linked to that charge's next forecast, even though the charge is paid by direct debit. A payment you renamed into something unrelated no longer counts as proof of who the charge is paid to; subscriptions really paid through PayPal are still recognised. Restoring and replaying a batch also stops giving a line the category of a forecast it is no longer linked to. A link already made stays until you undo it in the Auto-Pilot journal.
- **PayPal payments are named after the right merchant 🏷️**: A bank label such as "PayPal Europe S.a.r.l. et Cie" says nothing about who was paid, yet once you had renamed one PayPal payment, every later one took that name (all PayPal purchases became "Video streaming"). OmniBank no longer learns a rule from such a label and no longer applies one learned earlier; your exclusion rules still apply. A new PayPal, Stripe, SumUp, Lydia or Klarna payment now takes the name and category of a payment you already named with the same amount around the same day of the month. When the day is further away, or two merchants fit equally, the suggestion waits for your review. With no match, the payment stays in the catch-all category for you to name. The Auto-Pilot journal shows which named payment was used ("Recognised by amount") and what remains to confirm; when correcting such a payment, an explanation replaces "Remember this rule"; in the rules workshop, a rule learned on such a label shows as inactive, with a button to turn it into an exclusion.

## [1.9.0] - 2026-11-26

### Fixed & Ergonomics
- **An action the assistant says it prepared now gets its card 💬**: Some models (gemma4:e4b) write "I've prepared the transfer" without actually preparing it, so the chat showed "The announced action could not be prepared" and "Generate action cards" found nothing. OmniBank now asks the model to fill in the announced action as a form, with your existing accounts and categories as the only choices, and shows the card to validate as usual. This covers transfers, recurring charges, envelopes, categories and the expected paycheck; changes and deletions still need the model to prepare them. The "Optimizer (Bills & Fees)" role can also prepare a transfer to savings now.
- **A lighter Auto-Pilot journal on phones 📱**: Each batch now fits on one line (date and number of actions) and each decision on two (name and amount, then status, score, category and account), like the lines of the Journal. Restoring or undoing a batch and the actions of a decision (show the item, unreconcile, undo, edit) open from the "⋯" button, with the bank label and the details of the decision. About three times more decisions fit on the screen. The computer layout is unchanged.
- **Activity history readable on phones 🕓**: Each action used to take a whole card on a phone, field by field (date, action, item, detail, user). It now takes two lines, grouped by day: the item and its amount, then the action, the type of item, the time and who made it. "Show details" and "Undo this action" open from the "⋯" button. Undone or corrected Auto-Pilot decisions are now named after their bank line instead of an internal number, on computers too.
- **Recurring charges readable on phones 🔄**: In the Table view, each recurring charge used to take a card of seven labelled fields. It now takes two lines: name and amount, then frequency, day, reconciled payments (for example 3/5), the category (tap to change it) and "Closed" when it is closed. Tapping the line still shows its payments for the year.
- **Categories easier to manage on phones 🏷️**: Each category is now one line with a "⋯" button for Edit, Close or Reopen and Delete, instead of three buttons per line including a red one. Adding a category comes first and the list follows; renaming the types moves to the bottom of the page. On computers, the close and reopen buttons no longer talk about a "subscription".
- **"Next month" on the Cockpit reads like a statement on phones 🔮**: The four forecast cards (expected income, fixed charges, variable spending, net margin) are now four lines in one block, with the amounts aligned on the right and the net margin as the result line at the bottom. Tapping a line still opens its details.
- **The Auto-Pilot journal reads like a ledger on computers 📒**: Each decision now takes one line with aligned columns (status, operation, category, account, score, amount, actions) instead of three lines of badges. Clicking a line shows its details: the bank label, the reason, and for a decision you corrected, the name, category and amount before your correction. When the page is narrower, the score moves to the details and the account becomes a dot before the name. The batch header shows its date and number of actions, with "Restore before this batch" and "Undo the batch" as quiet text buttons instead of a red block. Amounts follow the language format (13,49 € in French).
- **A corrected amount now shows in the Auto-Pilot journal 💶**: After "Edit and learn" with a new amount, the journal kept showing the bank's amount (24.00 € → -24.00 € for an operation saved at 26.50 €). It now shows the amount you entered, with the same sign as the original one (-24,00 € → -26,50 €). The operation itself was always saved correctly.
- **Undoing a recurrence created by Auto-Pilot no longer leaves its forecasts behind 🔁**: Its planned operations stayed in the forecast as "monthly" operations with no recurrence, and "Edit recurrence" answered "Recurrence not found". They now go away with it, the bank operations it had picked up stay, and Undo in the header brings the recurrence back with its forecasts. An operation marked monthly without a recurrence is no longer shown as linked to one.
- **A manual statement needs this device to be unlocked 🔒**: When the vault was unlocked from another device (a phone, for example), "Fetch online" on a computer asked for the master password but the page already showed the statement as running, then finished, before anything was sent to the bank. Nothing starts now until the password is entered on this device, and the server refuses a manual statement from a device that has not been unlocked, including one asked of the assistant in the chat. Scheduled statements keep running with the vault opened elsewhere. A button stuck on "Fetching in progress…" with no statement running now goes back to normal by itself.
- **An internal transfer whose two sides arrive in the same statement is no longer split 🔁**: When one side only resembled an unrelated planned operation of the same amount (a 150 € income expected nine days later), that side stayed waiting for review and the other was saved as income, which shifted the savings account balance. Both sides now become one transfer. A planned transfer that the bank confirms is still matched to it. When the second side of a transfer arrives later and turns an income or expense into a transfer, it now also moves to a transfer category.
- **Card badges stay on one line 🏷️**: On the Cockpit, a badge such as "Risk" or "Provisional" no longer splits its icon and word over two lines next to a long title.
- **The Auto-Pilot Performance panel follows the theme 🎨**: In Titanium themes it has the same corners, shadow and top line as the cards next to it, and its icon follows the profile colour.
- **New icons in the main menu ✨**: The emoji of the menu are replaced by one set of two-tone line icons, on computers, in the phone menu and in the phone tab bar. They take the text colour, so the current page shows in your profile colour in every theme. "History" and "Actions" now have distinct icons (a list for operations, a clock turning back for the undo log). The Auto-Pilot page, its auto-statement and vault controls, and the first-run setup assistant use the same icons instead of emoji.

## [1.8.1] - 2026-11-23

### Fixed & Ergonomics
- **Text from the bank, imported files and the AI is always shown as text 🛡️**: A bank label, the reference of a transfer you receive, an imported file, a bank error message or an AI answer could contain HTML. In several places (the Cockpit timeline, notifications, bank connections, history, analytics, chat proposals) it was read as HTML instead of text, so a crafted label could run code inside OmniBank. All of it is now shown as plain text, and the page refuses to load code from another site or send data to it.
- **Names with an apostrophe no longer break buttons ✏️**: An account named "Livret d'épargne" made the "Adjust" button of a balance gap do nothing. The same applied to envelope, category, bank label and file names in several buttons.

## [1.8.0] - 2026-11-22

### Added & Improved
- **Restore points for the Auto-Pilot ⏪**: Before each batch it processes (bank statement or file import), the Auto-Pilot now keeps a copy of the profile's data with the lines it received, for 14 days. From the audit journal, "Restore before this batch" puts the data back as it was just before, keeping today's settings and bank access, then can replay the batch's lines with the current version without contacting the bank: a batch handled badly by an older version is redone cleanly. A point is taken before each restore, so it can be undone from "Restore points".

### Fixed & Ergonomics
- **Moving a bank line from one forecast to another is easier 🔗**: In the list to link an operation, a forecast that already holds a bank line showed that line's amount (an 8 € insurance at 51 €), so it could not be recognised and the next month's forecast looked like the right choice. The list now shows the planned amount with a "already linked" tag giving the bank amount, puts forecasts close to the operation's date first, and no longer offers skipped forecasts. A forecast whose bank line is moved elsewhere gets its planned amount back. The Auto-Pilot also gives more weight to the amount: a forecast far off in amount (8 € for a 51 € debit) no longer wins over a closer one for a better label or a closer date.
- **Undoing a link that was moved and put back works again ↩️**: When a bank line linked by the Auto-Pilot had been moved to another forecast and then unlinked, "Undo" on that decision failed with an error. It now undoes the right forecast and gives it back its planned amount, including for decisions already affected.
- **Undo and Redo in the header undo a whole action, in one press ↩️**: Linking a bank line to a forecast, unlinking it or undoing a decision changes several operations at once; the header arrows used to undo them one by one, which could leave a bank line on no operation in between. Each action is now undone and redone as a whole, journal decision included. Redo redoes the last undone action first, and a new action empties what can be redone, so an old change can no longer be put back over a newer one.
- **Linking onto a forecast that already holds a bank line swaps the two lines 🔁**: The forecast's previous line used to disappear until the next statement, which then attached it at random. It now moves to the operation you linked from, so no bank line is lost.
- **"Undo batch" frees the bank lines 🧹**: Forecasts kept the bank line of the undone batch with their planned amount, and links made by hand since then were undone in the wrong order. The forecasts are now fully freed and the lines come back in the waiting area. A forecast renamed since keeps its new name, and an operation deleted by hand (a duplicate) no longer comes back in the waiting area.
- **A statement no longer fails after a line was moved by hand 🏦**: When a line already linked by hand to another operation came back in a statement, the statement could stop with an error. It now recognises the operation that holds the line.
- **Naming one insurance contract no longer renames the others 🏷️**: When one bank label covers several contracts (one insurer, several insurances), naming one of them in the review used to give the same name to all the others waiting for review, so each had to be renamed again. The name now only follows within the same recurrence; the category still follows.

## [1.7.2] - 2026-11-21

### Added & Improved
- **A clearer countdown light on the Auto-Pilot ✨**: The light bar that sweeps across the next statement countdown now runs in a recessed slot, with a bright head and a trail that follows its direction. It stays still when the system asks for reduced motion.

### Fixed & Ergonomics
- **A card payment no longer appears twice when the bank still lists it as upcoming 💳**: The bank can list a card payment as debited and still as upcoming in the same statement. Both versions were added, so the payment showed twice in the operations to review and the upcoming one stayed deducted from the left-to-live amount. An upcoming payment whose debit is in the same statement, with the same amount and the same merchant, even when the bank cuts its label differently, is now left out. Payments added twice before the update stay: delete the upcoming copy.
- **Insurances whose amounts change together are linked to the right forecast 🛡️**: When a creditor raises several payments at once under the same bank label (a bank's home, car and legal insurances, up a few percent each), the Auto-Pilot linked each debit to the first free forecast, without looking at the amount: +48 % on one, -63 % on another, and one link confirmed automatically. Among several forecasts of the same creditor, the closest amount now wins, across the whole statement. The suggested forecast for an operation to review first offers a forecast already debited under the same bank label, and no longer offers a skipped forecast or one already tied to another bank line. Links made before the update stay as they are.

## [1.7.1] - 2026-11-18

### Fixed & Ergonomics
- **The left-to-live amount no longer deducts a payment that will not come ⏭️**: A recurring payment the bank never took, such as an account fee dropped by the bank, was deducted from the left-to-live amount until it was skipped. Once a full period and three days have passed without the debit, it is no longer deducted. The amount now shows on two lines below the gauge: late payments, still deducted, and payments awaiting their skip, no longer deducted. A click on either line opens the Recurrences page on those payments, where the timeline shows in violet the payments watched by the automatic skip. The automatic skip was also held back by any operation waiting for validation, so with a daily statement it could wait for weeks. Only an operation that may be the debit now holds it back: one linked to that payment, or an unlinked one with a similar amount.

## [1.7.0] - 2026-11-16

### Added & Improved
- **Several people can use OmniBank at the same time, each on their own profile 👥**: The open profile used to be shared by the whole server: when someone switched profile on their phone, everyone else switched too, and the vault of the profile left was locked, which also stopped its scheduled statements. Each device now keeps its own profile, so a household can share one server, with tracked transfers between profiles. A new device asks which profile to use when there are several (once per browser after the update); a protected profile still asks for its PIN, and each profile keeps its own unlocked session. Switching profile no longer locks the other profile's vault. Restoring a backup of all profiles is refused while another device is using another profile, since it closes every profile. A PIN on each profile is advised, so that nobody opens someone else's.

### Fixed & Ergonomics
- **A town name no longer passes for a merchant 📍**: Card labels end with the town ("X1234 FRESHMART MAPLETON"), so every shop in the same town shared a word. A lab payment was named after a supermarket by its rule, and the review suggested linking it to the house loan forecast named after that town; with the right amount gap, the loan instalment could even be linked automatically. A word that ends the card labels of at least three different merchants, or that appears in their labels without being in their name, is now treated as a place: it no longer applies a rule, suggests a forecast or links a recurrence. The same goes for words shared by every payment through a bank or a payment service.
- **No more forecast suggestion already tied to another bank line 🔗**: A forecast that the bank has already announced under its own label (a loan instalment, for instance) is no longer suggested for an unrelated payment with a different amount, nor linked to it automatically.
- **The category search starts empty for each operation 🔎**: In the operation form, a category search typed for one operation still filtered the list when the form was opened for the next one. The search field is now cleared each time the form opens.
- **Two profiles at the same bank no longer share their bank session 🏦**: Each profile numbers its bank connections from 1, and a connection's saved bank session (cookies, trusted device) was stored under that number and the bank's name only. Two profiles with an account at the same bank could therefore reuse each other's session. The session is now stored per profile. Sessions saved before the update are kept when only one profile has that connection; otherwise the bank asks to log in or confirm once more.
- **The pay cycle no longer ends before the pay arrives 📅**: On the expected pay day, and each day the pay was late, the current cycle had ended the day before: the day's spending counted in no envelope and the forecast tracking chart stopped before today. The current cycle now lasts until the pay arrives.
- **A transfer to your savings no longer takes a subscription's name 💸**: A 250 € transfer from the current account to the Livret A could be named after an iCloud subscription, because both bank labels contained the same first name. A single shared word now only counts when it starts one of the two labels, a name seen for 0.99 € is no longer lent to an amount more than ten times bigger or smaller, and a transfer whose two sides arrive in the same statement keeps the name of one of your rules only, otherwise it is named after its two accounts.

## [1.6.1] - 2026-11-13

### Fixed & Ergonomics
- **A payment no longer joins another merchant's recurrence because of its amount 🔄**: When automatic recurrence creation was on, any bank transaction with the same amount as an existing recurrence was attached to it and counted as a fixed charge: a 10 € doctor's visit became the bank's 10 € account fee, a 49.99 € purchase became the internet box. The forecasts and the pace gauge were skewed by it, with fixed charges too high and day-to-day spending too low. A recurrence now only takes a transaction from the same merchant, recognised by a word of its bank label. The same check applies when a debit announced by the bank is taken as a recurrence's next instalment. Links made before the update stay as they are.
- **The assistant no longer says it noted something it did not save 🧠**: With some models (gemma4:e4b every time, gemma4:31b most of the time), the assistant answered "Noted, I've saved it" without anything reaching its memory, so the fact was gone in the next conversation. The assistant is now asked once more to really save it, and if it still does not, a visible note under the answer says the information was not saved and that you can add it yourself in the assistant's memory.
- **No more false "action could not be prepared" warning under a question ✋**: When the assistant only offered to prepare something ("Would you like me to prepare the adjustment?"), the answer could end with "The announced action could not be prepared". An offer is no longer taken for an announced action.

## [1.6.0] - 2026-11-11

### Added & Improved
- **A new model comparison and new suggested models 📊**: The three suggested models come from a new benchmark of 9 models, each task run three times with more cases (13 envelope situations, 20 advisor questions, figures checked 7 more times). Top quality is now gemma4:31b (best score, 13.8 s), Recommended stays bonsai-2:27b, and Minimum stays gemma4:e4b in its November version, faster (3.4 s) and much more reliable with the advisor. In Configuration > AI Assistant, "How these models were chosen" gives each model a quality score out of 10 next to its task scores, with each task's weight in its column header (everyday work counts most: real statements, labels and envelopes; the advisor counts less but must still pass 75%), plus the smallest graphics card it fits on and its memory, measured on the card itself. Two models count as tied only when their scores and every task are within 4 questions; the lighter one then wins. On a phone, the table scrolls sideways with the model and its score kept in view. A second table gives the advised model for 8, 12, 16 and 24 GB cards, and the rules behind each label are written under the table.

### Fixed & Ergonomics
- **A realistic average pace with a short history 📉**: The Cockpit's pace gauge spread your spending over the whole period (six months by default) even when OmniBank only knew a few weeks of transactions, so the average came out far too low and showed overspending of several hundred percent. It now divides by the days actually covered: after a first statement covering 34 days, an average of 3.57 €/day becomes 18.89 €/day.
- **"Undo" on an Auto-Pilot entry sends it back for review ↩️**: In the Auto-Pilot audit log, "Undo" on a transaction the Auto-Pilot had accepted (a booked or upcoming bank transaction) used to delete it, so it could not be corrected, and the next statement brought it back unchanged. It now goes back to "Transactions to Review", where Edit fixes its name and category. A transaction that was already waiting for review is still removed by "Undo".
- **Cockpit figures marked as provisional after a first statement ⏳**: While OmniBank knows less than four full months of your transactions, some regular charges have not been spotted yet, so the remaining budget is probably too high. The "Remaining Budget" gauge now says "Provisional estimate: short history" and turns grey instead of green, the "Balanced Budget" badge becomes "Budget to be confirmed", the end-of-cycle forecast gets a "Provisional" badge instead of a green amount, and the pace gauge shows "Pace to be confirmed" in neutral blue instead of a red or green verdict. Hovering or opening them explains why, and all of it goes away once the history is long enough.
- **An Ollama server without models no longer looks broken 🤖**: When the server answers but has no model installed yet, the setup wizard's AI step now says the connection works, no longer in red, and shows the recommended models right below with their Download button. Configuration > AI Assistant shows them too in that case. When no server answers at the address, the message says so and explains how to install Ollama. If the chosen model is missing from the server, the advisor now says which model is not installed and where to pick or download another, instead of "Ollama error (HTTP 404)".

## [1.5.0] - 2026-11-09

### Added & Improved
- **Connect your bank from the setup wizard 🏦**: Choosing "Sync online" in the setup wizard now walks you through the whole thing: unlock the vault, connect your bank, link the accounts found online to OmniBank accounts, then run the first statement when the wizard closes. Each step shows a tick once done, and the last screen sums it up. It used to stop at the choice, leaving everything to find later under Accounts.
- **Recommended AI models 🤖**: The wizard's AI step and Configuration > AI Assistant now suggest three models, Minimum, Recommended and Top quality, with the graphics memory, typical answer time and download size of each. "Use" picks the model and sets its temperature and context; with Ollama, "Download" fetches it with a progress bar. The choice comes from a benchmark of 16 models on OmniBank's own tasks.
- **Create all your bank's accounts in one click 🏦**: The account linking window now lists every account your bank shows that is not in OmniBank yet, loans included, ticked by default with its detected type and current balance. Untick the ones you don't want and one button creates and links the rest. An OmniBank account with the same name is linked instead of duplicated, and if you already have unlinked accounts, only exact name matches are ticked so nothing is created twice.
- **Recurrences from the first month for fixed charges 🔄**: A loan instalment, an insurance premium, an internet box or an energy contract now becomes a monthly recurrence as soon as it shows up once, with its upcoming occurrences, so forecasts work from the very first statement instead of after three months. Subscriptions, taxes and savings payments (life insurance, retirement plans) still wait, since they are often one-off or irregular; savings payments get their own starter category, "Épargne et placements", to check. It shows as "Recurrence (1st month)" in the Auto-Pilot feed and can be undone there if the charge does not come back. Automatic recurrence creation is now one of the Auto-Pilot automations (15 instead of 14) and part of Full Autonomy; profiles already in Full Autonomy get it with the update, counting only the last six weeks of history.
- **See how the recommended models were chosen 📊**: Configuration > AI Assistant now has a "How these models were chosen" section under the three model cards. It shows the benchmark behind them: scores on labels, a real statement, envelopes and the advisor, answer time and memory, including an alternative and two models that were not chosen, with the flaw that ruled them out. An "And the recommended settings" part explains the context, temperature and thinking the cards apply, with the measured reasons.
- **Choose whether the advisor's model thinks first 🧠**: A new switch in Configuration > AI Assistant > Advanced settings, on by default, lets the model draft its reasoning before each advisor answer. Keep it on with gemma4:e4b or bonsai-2:27b, which otherwise skip their tools and get figures wrong; with qwen3.8:27b, turning it off answers in 7 to 8 s instead of 12 with no measured loss. Chat titles, reports and category name suggestions no longer think at all.
- **A clearer Accounts page 🏦**: Your accounts now come first, right under the vault, automatic statement and pending-operation status; bank connections move to the bottom. Each account takes one line with its colour edge, type, rate or instalment under its name, and the same four buttons on every row: fetch or import, transactions, edit, and a "⋯" menu for main account, interest, colour, close and delete. "New account" opens the same window as editing, so a rate or an instalment can be set from the start. On phones, an account takes two lines and "⋯" opens a sheet at the bottom of the screen. Escape now closes the account windows.

### Fixed & Ergonomics
- **Account totals no longer mix currencies 💱**: On the Accounts page, a group holding an account in another currency added dollars to euros in its total. Each currency now has its own total.
- **The advisor remembers long conversations better 🧠**: When a long conversation is summarised, the summary now keeps facts, decisions with their reason, your preferences (how to address you, answer format) and open questions in separate sections, and keeps only the corrected value when you corrected something. With a small model (gemma4:e4b), the advisor now recalls 9 to 10 facts out of 10 after three summaries, against 6 to 7 before. A summary cut short is no longer saved: the previous one is kept until the next try.
- **The advisor no longer gets stuck after many lookups 🧠**: When a question needed more than four data lookups, the advisor's final answer could go on thinking for minutes. It now writes that answer straight away, at a reasonable length.
- **No more raw tool code in the advisor's answers 🤖**: Some small models write a data request as text (`<tool_call …/>`) instead of making it. The advisor now runs the request and never shows that code.
- **No more large gaps in Configuration on medium-width windows**: Between tablet and desktop width, fields shown side by side on a wide screen (such as temperature and context in the AI advanced settings) were stacked with a large empty space under each one. They now take only the room they need.
- **A recommended model always comes with its settings 🌡️**: Choosing a recommended model from the model list in Configuration now applies its temperature and context too, as its card already did. When the model in use runs with a hand-changed temperature or context, its card offers "Restore its settings". The temperature tip was also wrong: it only affects the advisor and budget suggestions, since categorisation and import always use 0.1.
- **Make an existing transaction recurring 🔄**: The "Recurring operation" switch was greyed out when editing a transaction, including in Auto-Pilot's correction window, so a subscription paid once could not become a recurrence from there. It now works on any transaction that is not already part of a series: the series starts from it, monthly by default, and its next payments are forecast. The switch also shows clearly when it is on.
- **Keywords and AI work together 🤝**: With AI turned on, the label keywords that proved reliable now come first: telecoms, energy, insurers, loan instalments, bank fees, subscriptions, transfers to people, savings payments, and the bank's own insurance and consumer loan debits. AI only handles what the keywords do not know, such as local shops. On a real first statement, checked against the user's own categories, transactions filed in a wrong category without being flagged went from 10 to 2, with 10 transactions to check instead of 22 without AI.
- **Your corrections update the other transactions to check ✏️**: Correcting a transaction in Auto-Pilot's review list (with "Remember this rule") now updates the suggestions of the transactions still waiting: same bank label, or a match leading to the category you just chose. Correcting "AMAZON EU SARL" into an "Amazon" category moves "AMAZON PAYMENTS EUROPE" there too. They stay to check, and one purchase at a multi-purpose shop such as PayPal does not decide the others.
- **No more unrelated forecast suggested to link 🔗**: A transaction could be offered a forecast of a completely different merchant just because the amount matched (a doctor's visit offered the bank's monthly fee). When the forecast comes from a recurrence already seen at the bank, its bank label must now share a word with the transaction; forecasts you entered yourself are still offered on the amount.
- **End of cycle with loan accounts 🏦**: On "All accounts", the Cockpit's end-of-cycle forecast started from net worth, so the capital still owed on a loan dragged it tens of thousands of euros below zero. It now starts from your cash, current accounts and savings; the same goes for the treasury of Organisation mode.
- **The right balance from the first statement with Auto-Pilot 🧮**: An account created from your bank starts with today's balance, and its first statement then added the month of history that balance already contained, so the reconciled balance no longer matched the bank's and the remaining budget was too low. On an account's first statement, its starting balance is now set so that the reconciled balance equals the bank's.
- **A debit already announced by the bank is not forecast twice**: When a recurrence is created while the bank already announces its next debit, that debit now stands in for the forecast of the month instead of being counted next to it.
- **Auto-Pilot feed: right times, amounts and labels 🕒**: Decision times were an hour off (two in summer), so a decision made minutes ago read "1 h ago". Created recurrences showed as green income instead of expenses, and some decision reasons showed an internal code instead of their name.
- **Auto-Pilot categorisation with "thinking" models 🧠**: With a model that reasons before answering (Qwen 3.x, Gemma 4 12B and larger), Auto-Pilot left nearly every transaction uncategorised, with no message: the model ran out of room before writing its answer. OmniBank now asks for a direct answer for categorisation and CSV extraction.
- **Categorisation with models that answer as a list**: Some models (Mistral Nemo) return their categories as a list instead of the expected format, and every category was dropped. Both formats are now read.
- **The linking window no longer forgets an account you just created 🔗**: After "Create & link", a background refresh could drop the new account from the list. Its row then looked empty, another account could lose its link on the next save, and a second click failed with "Internal server error". The list now stays up to date, and a duplicate account name gives a clear message instead.
- **Categories on a new profile 🏷️**: A new profile only has the two catch-all categories, and AI could create at most two new ones per batch, so a first statement ended almost entirely in "Dépenses diverses". On a profile that is just starting, AI now creates general, reusable categories (groceries, fuel, telecoms, insurance…); with AI turned off, keywords in the bank label give the same kind of starter category. Both stay to be checked. A few unambiguous label codes now come before AI: fuel pumps ("DAC", the code card statements use for an automatic fuel pump, which AI filed under groceries), motorway tolls and the tax office. They go straight into your own equivalent category when you have one (for example "Essence"), otherwise into a new one. A transaction left in a catch-all category is no longer treated as reliable, so it shows up for review instead of passing unnoticed.
- **One setting less when unlocking the vault 🔐**: The "Sync on unlock" checkbox is gone from the unlock window, where it was saved as a permanent setting each time. Unlocking now runs a statement only if automatic statements are turned on and one is due; to keep OmniBank from contacting your bank by itself, turn automatic statements off.
- **Better sorting without AI 🧮**: Without AI, a first real statement went from about half to about three quarters of its transactions categorised. Your salary is recognised from the net pay and pay day declared in the setup wizard. Transfers to and from people (Wero, online transfers) get their own categories, sent or received. Well-known multi-purpose shops (Amazon, Auchan) get a starter category to check instead of the catch-all. More keywords are recognised (cash withdrawals, interest, more insurers), and fixed charges (insurance, loans, telecoms, energy, subscriptions, taxes, direct debits) are now recorded as fixed expenses. Names are cleaner too: "X1234 UEP*ALIM SUPER U LYO" becomes "Super U", "ORANGE SA-ORANGE" becomes "Orange".
- **Far fewer transactions to check without AI ✅**: Without AI, almost every transaction sorted by a keyword was left to check, even when the keyword could not be wrong. Telecoms, energy, insurers, loan instalments, bank fees, subscriptions and transfers to people are now trusted; shops that sell everything and short keywords still ask for a check. On a real first statement, transactions to check went from 38 to 21 out of 46. A transaction left in the catch-all category no longer shows a higher confidence than a real category. The bank's own insurance debits ("0123456 CREDIT AGRICOLE…") and its consumer loan instalments ("CRCAM…") now get their category, and more names are readable: "Échéance prêt …4821", "Impôts (DGFiP)", "Assurance Crédit Agricole", and a transfer between your own accounts is named after them ("Current account → Livret A").
- **The setup wizard's AI switch and "Test" button 🔌**: Turning AI off in the wizard saved nothing, so AI stayed on when a previous configuration had it on (after "Clear database", for example). Testing an address also saved it right away, and when the step opened with AI already on, the test ran with the default local address and replaced yours. Turning AI off, or skipping the step with "I don't have Ollama", is now saved, and testing an address no longer saves it: it is saved only when you move on with AI on. When AI is on but its server does not answer, the label keywords now give transactions a category to check instead of leaving them in the catch-all.
- **The setup wizard saves the model it shows 🤖**: After "Test", the model list went back to its first entry while the recommended model card still showed the configured model, and it was the list's model that got saved. The list and the cards now always show the model that will be saved, and the cards follow a change made in the list, in the wizard and in Configuration.
- **The declared salary no longer creates transactions 💰**: The net pay entered in the setup wizard created a monthly salary recurrence with twelve planned transactions, and could overwrite the amount of another income recurrence. It is now only used to recognise your salary in your bank transactions and to estimate your next pay until a real one is known.
- **Transfers between your own accounts in a single statement 🔁**: When both sides of a transfer (current account to savings, for example) arrived in the same statement, they were recorded as an expense and an income. They are now joined into one internal transfer. Loan instalments stay expenses.
- **An income no longer gets an expense category**: On a new profile, a category the AI had just created for expenses could be given to an income (an overdraft top-up filed under bank fees). Such a transaction now keeps its catch-all category and stays to be checked.
- **The review list says when AI is still at work ✨**: After a statement, transactions waiting for AI showed up in Auto-Pilot's review list, then most of them vanished at once when AI answered. The list now shows a banner while AI is completing them, marks those rows "AI at work", and updates by itself until AI is done, so you don't fix by hand what AI is about to handle.
- **The statement notification shows what is really left to check 🔔**: It was written before AI finished sorting the transactions, so it could announce 50 transactions to check when only 13 remained. It is now updated once AI is done.
- **The first statement of a new profile is no longer blocked as suspicious 🛡️**: The integrity guard, which holds back a statement when none of its transactions match the account's history, counted planned transactions as history. The salary forecasts created by the setup wizard made a brand-new account look established, so its very first statement was always blocked and every transaction left waiting for review. Only transactions that actually came from the bank now count.
- **"Clear database" really starts over 🧹**: It deleted accounts, transactions, budgets, recurrences and categories, but left the undo history, notifications, AI conversations, Auto-Pilot learning, Simulator scenarios and settings pointing to deleted accounts. Bank connections also kept their link to the deleted accounts, so the first new account could receive another account's transactions. All of that is now cleared; your settings and bank connections, credentials included, are kept, and you only need to link the bank accounts again.

## [1.4.4] - 2026-11-06

### Fixed & Ergonomics
- **Cockpit: forecast windows that match their figures 🔮**: The curves in the "End of cycle" and "Cashflow Vigilance" windows mixed the reconciled balance with transactions not yet reconciled, so they could end tens of euros away from the figure shown above them. They now start today and end exactly on that figure: one curve of planned transactions for the end of cycle, and two curves, without and with planned income, for Cashflow Vigilance. The past part, already shown by "Period trend", and the period tabs are gone from these two windows. The Cashflow Vigilance message now says plainly that the dip assumes no income arrives.

## [1.4.3] - 2026-11-05

### Added & Improved
- **Start a new series from a recurring transaction 🔁**: When you edit a transaction that belongs to a recurring series, a third choice, "Start a new series", lets it leave its series and start a new one with the same frequency and duration, for example when "Taxes - 2025 balance" becomes "Taxes - 2026 balance". The old series keeps a skipped occurrence in its place, so it is not recreated, and its upcoming occurrences stay as they are; Undo puts everything back.
- **Period trend without the Simulator 📈**: The Cockpit's "Period trend" curve now shows even when the Simulator is turned off, like the "Next Month Outlook" cards.

### Fixed & Ergonomics
- **Statement notifications only when there is something to do 🔔**: A statement sent a notification even when nothing had changed. It now notifies only for new transactions or transactions to reconcile or check; failed banks and two-factor requests are still notified, and the button and the time of the last statement still update. The statement summary also counts the transactions Auto-Pilot handled on its own, which it used to report as zero.
- **An envelope's cap no longer jumps because of transactions not yet categorised 💰**: Right after a statement, unknown bank lines wait in the catch-all category ("Dépenses diverses") until AI sorts them. Envelope analysis took that category for a spending habit and proposed adding it to a matching envelope, with a cap raised by the whole amount (for example 50 € to 700 €). With envelope auto-creation on, the raise happened right away, or when the option was turned on later, even after AI had moved those transactions elsewhere. That category is no longer proposed, and a pending addition is recalculated from the current transactions when it is applied: if they have been recategorised, it is withdrawn. Changes made by auto-creation now show "Automatisme (Enveloppes)" in History, and the Budgets page shows the previous cap next to the new one.
- **Bank modules: a revoked or expired signing key is now refused 🔒**: A module signed with a subkey whose main key was revoked or had expired was still accepted. It is now refused, as gpg does.

## [1.4.2] - 2026-11-05

### Fixed & Ergonomics
- **Statements after a long absence 🔄**: "Fetch online" always went back exactly 30 days, so any longer absence left a gap in your statements. It now goes back to the last transaction processed on each account, up to 75 days.
- **No more lost bank lines**: A new statement replaced the previous one even when some of its lines had not been processed. Those lines are now handled with the new statement, unless you dismissed them or the integrity guard blocked that statement.
- **Reconciled transactions keep the bank amount**: A transaction linked to a forecast with a different amount kept the forecast amount, which made the reconciled balance wrong. It now takes the bank amount. Transactions reconciled before this update are not changed.
- **Exact amounts are matched first**: A statement line with a close amount could take the forecast of another line (10 € on the 72 € forecast), which then took a third one. Lines whose exact amount exists now choose their forecast first.
- **Fewer false duplicates**: A bank line is no longer suspected of duplicating a forecast already linked to another line of the same statement, and it now counts in the reconciled balance.
- **A recurring payment is no longer swallowed by the previous one**: A bank line could be taken for a transaction of the same amount already linked to another bank line up to 30 days earlier, such as the previous month's subscription, and was then left out of the reconciled balance. Such a transaction is now recognised as the same line only within a few days; a transaction you entered and reconciled yourself keeps the 30-day tolerance.
- **A purchase is no longer mistaken for a subscription from the same merchant**: A purchase was suspected of duplicating a forecast from the same merchant whatever its amount (81.70 € against a 9.95 € subscription) and stayed out of the reconciled balance. The amounts must now be close.
- **Bank amount in the review**: Auto-Pilot's review now shows the bank amount next to the forecast amount when they differ, and the correction window shows the bank amount next to the bank label.

## [1.4.1] - 2026-11-05

### Fixed & Ergonomics
- **Bank modules now verified before installation, on Docker and Windows 🔒**: Bank modules are downloaded by woob, which skipped their signature check when the right tool was missing, so they were installed unchecked. The Docker image and the Windows app now check every module against the expected signing keys and refuse one whose signature does not match, keeping the version already installed. On Windows, modules installed before this update are downloaded again and checked the next time they are used.
- **Bank modules can now update ⚙️**: The list of available modules was only downloaded once, so module fixes never reached existing installations. Installations with a bank connection now refresh it once a day; a network failure or a refused list leaves the working modules untouched.
- **Windows updates clean up after themselves**: Each automatic update left a folder with a copy of the installer in the Windows temporary folder, which could add up to several gigabytes. They are now removed when the app starts.

## [1.4.0] - 2026-11-05

### Added & Improved
- **Online Statement Without Waiting for the AI ⚡**: "Fetch online" no longer waits for your AI model, which could add more than a minute to the statement. Transactions arrive first with your rules and history, those with an unknown label in a fallback category and marked for review; the AI completes them right after, never overwriting what you changed in the meantime, and a message tells how many it completed. If the AI does not answer, the transactions simply stay marked for review. The button says what is happening ("Crédit Agricole · Livret A…", then "AI is reviewing labels…") and stays usable during the analysis; it picks up its progress and step after a page reload or a change of page. A transaction still marked for review no longer serves as a reference for the next ones: its fallback category could spread and be approved on its own at the next statement.
- **Good to Know When Updating ⚠️**: Your envelope amounts may change even though your spending has not. In personal mode, monthly envelopes follow your pay cycle instead of the calendar month; bars show what was spent to date and what is planned, no longer reconciled spending; fixed charges no longer count in the totals (an option brings them back); an envelope without a category no longer counts every expense. Filters by type are replaced by groups sorted by urgency. A message sums these changes up the first time the Budgets page opens, for profiles that already had envelopes.
- **Budgets Redesigned for Day-to-Day Tracking 🎯**: The Budgets page now opens on pending suggestions, the current period and a one-line summary of what needs attention; each group of envelopes (pay cycle, yearly, long term…) starts with its total, the same one as in the sidebar, followed by its envelopes as compact rows sorted by urgency; yearly envelopes can be viewed year by year (over budget, close to the limit, ahead of pace). Each row shows what was spent to date against the limit, the operations still planned, a marker for the expected pace and a plain status ("Over by 57.74 €", "98.47 € left"). In personal mode, monthly envelopes now follow your pay cycle like the Cockpit (they used to reset on the 1st of the month) and envelopes made of fixed charges are folded into "Planned charges", with a progress bar per period (monthly, yearly) that stays visible when folded and an explanation of what puts them there (most of their spending comes from your recurring payments) and how their limit follows those payments; in organisation mode nothing refers to pay, envelopes are grouped by account and ended ones are listed last. Secondary tools sit in a "Tools" menu, and the "Budget coverage & available balance" panel is removed.
- **Envelopes in the Sidebar, Your Way 📌**: Pin the envelopes you want to keep an eye on (from an envelope's detail or from "Tools > Customize display"): they appear at the top of the sidebar, before the totals per period, which can now be hidden, and each item of the sidebar can be given a shorter name of your own. Totals leave planned charges out by default, so they show what you actually spend freely (an option brings them back in). The sidebar now uses the same labels, colours and progress bars as the Budgets page.
- **Simpler Envelope Window 🗂️**: An envelope's detail now shows the same gauge as its card (spent to date, planned, expected pace, "218.10 € left"), then its transactions with readable dates and a "planned" tag on upcoming ones, and Pin and Lock buttons that show their state. "Edit" replaces the detail instead of adding the form below it; Cancel or Escape brings it back. While editing, the window widens into two columns: on the right, the transactions the ticked categories track over the period, updated as categories are added or removed, with those brought in by a new category highlighted, so a miscategorised transaction stands out at a glance. Projects and savings pots keep the same layout: on the right, their linked transactions (and a savings pot's deposits and withdrawals), or how to link them. The form lists the tracked categories first, with their usual spending (the 12-month monthly average, which used to be labelled as this month's) and a "Use as limit" button; the list shows spending categories first, and those another envelope already tracks are gathered at the end, in orange with that envelope's name, and can no longer be ticked (saving used to be refused). The type is only chosen at creation, "Limit" replaces "Target amount", the wrong hint "0 = all of the month's spending" is gone and "Archive envelope" moves to the footer. "Align on actual", which offered to bring the limit down to the spending of the start of the period, becomes "Raise to …", offered only when the envelope is over. The window uses the same dimmed, blurred backdrop as the app's other windows.
- **Deleting Several Envelopes, Without Bad Surprises 🗑️**: "Bulk delete" becomes "Delete several envelopes…" and opens in a window: one choice per group of the page (planned charges, long term and dated envelopes included) with their count and names, nothing ticked at first, the total on the button ("Delete 6 envelopes") and a warning about savings pot deposits. "Undo" restores everything at once: envelopes, categories, deposits and pending suggestions. Undoing a deletion used to bring envelopes back without their categories, and savings pots without their deposits.
- **Envelope Suggestions in a Single Panel 🧭**: "Tools > Envelope suggestions" now opens a side panel next to your envelopes instead of a settings dialog, a three-step assistant and a simulator inserted in the page. Suggestions from the built-in engine appear at once, with a one-line summary (what they cost per month and what is left from your pay or receipts), then the list: additions to your existing envelopes first, then new envelopes, each with its categories, an editable amount and a few example transactions. "Refine with AI" is optional, "Adjust the amounts" offers three plain levels (tight, usual, with headroom), categories can be removed or attached to another suggestion, and the main button says what it will do ("Create 3 and complete 1"). Envelopes proposed by Auto-Pilot open in the same panel. Once applied, the page scrolls to the envelopes that changed and highlights them: the new limit, the added categories and a line such as "Completed: limit 221.62 € → 266.62 €" stay visible for two minutes.
- **Smarter Envelope Suggestions 💡**: Envelope suggestions (the "Suggestions" assistant and Auto-Pilot's background analysis) now only cover discretionary spending: planned charges such as loans or subscriptions are already tracked by your recurring payments and are listed apart. The AI now knows your existing envelopes: a new category that belongs in one of them is suggested as an addition to it (its limit grows by the suggested amount) instead of a near-duplicate envelope, and never into an envelope of planned charges. In organisation mode, the reference income is the last twelve months of receipts, and dated envelopes are spread over their duration, so suggestions are no longer cut down by mistake. Without AI configured, suggestions keep working with the built-in engine, and the "Refine with AI" button is no longer shown. With a reasoning model, the AI now answers in seconds instead of timing out after several minutes; when it does not answer, the suggestions are clearly labelled as coming from the built-in engine. Suggestions no longer group a single category under a theme name or call discretionary spending a fixed charge, a category with mostly yearly spending added to a monthly envelope counts per month, and nothing is scaled down when no reference income is known.
- **Envelope Alerts 🔔**: A notification is sent when an envelope reaches 90% and when it goes over, once per envelope and period, in personal and organisation mode.
- **Budget Suggestions That Respect Your Limits**: Auto-Pilot no longer moves envelope limits a little every month (it used to bring them closer to what you spent, hence amounts like 95.63 €). It now only suggests a new limit, rounded to 5 €, when an envelope has been over budget, or clearly underused, for three periods in a row, and never applies it on its own.
- **Lighter, More Focused AI Assistant 🪶**: The tool descriptions sent to the model with every message are about a third shorter, and the default "Conseiller financier" role keeps only everyday tools (about half the previous size), so answers start faster and the right tool is picked more reliably. For a detailed project or loan simulation, a full data audit or deleting categories, envelopes or recurrences, the assistant now tells you which conversation role to choose. The "Generate the action cards" button asks the model for the action it announced instead of guessing it from the text, so it no longer produces a wrong card.

### Fixed & Ergonomics
- **AI assistant in the desktop app**: The Windows app now includes the documentation the assistant relies on to answer questions about OmniBank, which was missing from the build.
- **Simulator: a projection that matches the chosen account 🔮**: An account with no variable spending, such as a savings account, no longer inherits all of the profile's envelopes, which announced a huge overdraft and an impossible savings effort. No effort is suggested on such an account, the effort shown is the real percentage, and the salary is only mentioned on the account that receives it.
- **Simulator: planned flows counted correctly**: Unreconciled charges and transfers from the current and past months are now part of the projection, recurring income and planned transfers are kept at every prudence level, nothing is counted twice in the current month, and one-off income such as yearly interest is no longer repeated every month.
- **Simulator: chart and events**: Changing the target account no longer leaves an outdated curve on the chart until the page is reloaded. An event can be attached to an account and then only affects that account.
- **Simulator in organisation mode: a realistic year 🏢**: Income and transfers between accounts now come back in the month they happened last year, and a yearly grant no longer needs to look like a paycheck. Variable expenses are smoothed over 12 months and large recurring or seasonal expenses are counted; only a large isolated expense with no equivalent in three years is set aside, and only with at least two years of history. The accounts now add up to the whole treasury.
- **Simulator: fairer averages**: Variable expenses and rare fixed charges are divided by the months elapsed, not only by the months with an expense. A custom income now goes to the account that receives your income, planned transfers are kept with a custom or disabled income, and a recurring variable expense already in the average is no longer counted a second time.
- **Simulator on a phone**: The page title, the settings banners and the event form no longer get cut off, the header no longer stays stuck over a third of the screen, and the monthly details no longer show "-0,00 €" or "+0,00 €".
- **Automatic envelope creation**: proposals already pending when you turn on "Auto-create without approval" are now created too, as soon as the option is saved (they stayed pending indefinitely), and "Run an analysis now" no longer says "All envelopes and categories are up to date" when it has just created some. A message at the top of the Budgets page lists the envelopes created or extended and their categories, including by the background analysis, and stays until you click "Got it". A proposal aimed at a deleted envelope no longer holds its categories back. A category you remove from an envelope (deletion, undo, edit) comes back as a plain proposal: it could be recreated within a minute. After a deletion, these proposals arrive at once, with a message explaining that the choice is yours and that new categories detected in the future will still be created automatically. When several categories were added to the same envelope in one analysis, only the last one raised the cap: each one now counts.
- **Auto-Pilot Budget Suggestions**: "Review" on the Auto-Pilot banner and the "Suggested limit" badge on an envelope now open the suggestions panel, with three groups (additions to your envelopes, limits to review, new envelopes) and a "Dismiss" button on each suggestion. Adding a category to an envelope now builds on its current limit: it used to restore the limit known when the suggestion was made, overwriting your own changes or another addition to the same envelope. The "Review" button stays readable: its gradient faded to white under white text.
- **Creating an Account from "Link accounts"**: The account created from this window is now linked and saved straight away (the link used to be lost unless you also clicked "Save", so the next sync of that bank failed). The window closes once every account of the bank is linked; otherwise the row shows "Created and linked" and the new account is selected, where the list used to look empty.
- **A Real Statement Only When It Is Needed**: The 3-hour delay between statements is gone. A statement now starts only when it is needed (none has been fetched yet, or the last one is older than your chosen interval) or when you ask for it with "Fetch online"; otherwise the last statement stays valid. Unlocking the vault after four hours no longer fetches one if your interval is 24 hours, and entering your password to link accounts no longer starts a statement alongside the list of accounts. Opening "Last statement" when none exists fetches the first one. Scheduled statements and the button now share the same lock, so your bank never receives two connections at once, and envelope suggestions no longer stop during the delay that followed a statement.
- **"Fetch online" Button No Longer Gets Stuck**: At the end of a statement, the button could stay on "Updating your data…" and remain unavailable until the page was reloaded. It now always finishes.
- **Open Pages Follow Background Changes**: Envelopes and suggestions added by the background analysis now appear without changing page: on Budgets and Auto-Pilot, on the Cockpit's Auto-Pilot tile and in the sidebar, about ten seconds later. The update waits while you are typing or a window is open, and nothing reloads when nothing has changed. When the AI completes transactions after a scheduled statement, the page and the sidebar now update: this refresh never ran. On Trends, a setting you changed (duration…) no longer goes back to its previous value when you return to the page, and a renamed or new account appears in the list without a reload. Data read just after saving could occasionally still be the previous version.
- **Auto-Pilot Tile on the Cockpit**: The tile now follows the real state as soon as it is known. It used to keep the state of your previous visit: back on the Cockpit, it could still announce "2 to review" after you had handled them, or nothing when new ones had arrived, and turning Auto-Pilot on or off did not change it. After a page reload, it no longer shows "Standby" while Auto-Pilot is active.
- **"Fetch online" Button**: The progress bar now runs to the end while your data is being updated, then the button flashes once when the new transactions and the notification are there. When only some banks fail, it reads "Sync done · 1 bank failed" instead of turning the whole sync into an error. The animation no longer stops after a few seconds: the page reloaded and the button went back to idle while the statement was still running.
- **Pay Cycle of Other Profiles**: With several profiles, background tasks (envelope alerts, budget suggestions, forecasts) now use the pay day of the profile they work on, not that of the profile open on screen.
- **Budget Envelopes: Reliable Totals 🎯**: An expense now counts in a single envelope: a category already tracked by another envelope over the same period (and the same accounts in organisation mode) can no longer be added, which prevents double counting; dated envelopes of different fiscal periods may still share a category. Existing duplicates block nothing: they are flagged on the envelope's card, which stays editable. A spending envelope needs at least one category (it used to count every expense of the profile); those without one are flagged on their card, and the automatic follow-up of recurring charges now adjusts monthly and yearly envelopes in proportion to the charge's frequency and leaves dated envelopes alone.
- **Sessions Kept Out of Server Logs**: The session keys of your unlocked bank vault and of PIN-protected profiles no longer appear in the server's access logs, where anyone reading them could see them.
- **"Sync on unlock" Is Always Respected**: Unchecking this box when unlocking the vault could still start a statement, because your choice was saved at the same moment as the unlock. Unlocking from outside the connections page also showed the box in the wrong state and reset automatic statements and their interval to their defaults. Your choice now applies straight away and your other settings stay as they are.
- **PIN Unlock in the Mobile App**: A correct PIN could send you straight back to the lock screen. It now unlocks the profile the first time.
- **Attachments in the Mobile App**: Opening an attachment could replace the app with an error page. Files now open in your phone's browser, from the paperclip in the Journal and History or from the transaction form. Links that leave the app, such as CSV exports and bug reports, also open there. With several files, the paperclip opens the form that lists them all.
- **CSV Export**: A single transaction without an entry date made the whole export fail. It now exports normally, using the transaction date in that case.
- **Backups in the Mobile App**: Downloading a backup from the app appeared to work but saved nothing. It now downloads through your phone's browser.
- **Readable Main Buttons With Any Profile Color**: White text on the main buttons was hard to read with a pink, green or orange profile color. The button background now darkens just enough to keep the white text readable.
- **Budget Automations Explained Correctly**: The Automations window, the Auto-Pilot settings and the setup assistant still described the old monthly smoothing and when the analysis runs. They now match what actually happens, and the budget documentation has been rewritten.
- **Button Text That Fits on Phones**: On the Cockpit, the Auto-Pilot button no longer spills out or crushes its label: on a phone it shows the status text instead. The delete button on the Accounts page, the pagination in Auto-Pilot and the last chart mode in Trends stay inside the screen on small phones, decision badges wrap instead of being cut off, and the History filters wrap on tablets.
- **PDF export: a preview that matches the print 📄**: the preview applies the same rules as the PDF whatever the theme and compact display. The page count and cut lines are computed as they will print, and the count is shown as an estimate. The blank last page is gone and a table title no longer stays alone at the bottom of a page.
- **PDF export: what was asked for, nothing more**: skipped transactions no longer appear in the detailed list, the account summary respects the chosen accounts, unticking a category also removes the inactive rows of that type, and the offered types and categories follow the requested period rather than the year shown on screen.
- **PDF export on phones**: the preview shows the sheet with its real layout, scaled to the screen width, with whole amounts and cut lines in the right place. The Print and Add a page break buttons no longer overflow.
- **PDF export: a readable transactions table**: the text size adapts to the number of columns and headers wrap instead of being cut.
- **PDF export: account balances**: the account summary showed 0.00 € for every account, and the income statement showed zero cash and zero reserve. The real balances now appear, and cash follows the accounts in the report without counting loans. The figures band now reads "Expenses" and "Net result", matching what it totals. The income statement and certification texts follow the interface language.
- **Simulator: a realistic Recommended mode**: it forecasts from known income and charges, plus what your history shows as regular (refunds, sales, bonuses, charges without a recurrence). It only removes exceptional purchases above 800 € and reads everyday spending over 18 months. A one-off loan or win does not count as income. Advanced mode keeps the setting free, with levels renamed to say what they do.
- **Simulator: the prudence slider works in organisation mode**: at its maximum, it keeps only the income that also came the year before, at the lower of the two years, and uses the expenses of the more expensive year. A grant no longer spreads over every month when the slider is low.
- **Simulator: current month and recent profiles**: with income disabled or custom, the current month no longer counts the expected pay. With under 4 months of history, envelopes serve as a guide and a message says so. A recurring charge entered as a negative amount stays a charge.
- **Header and titles on phones**: in organisation mode, the profile, role and bell fit on screen, with the logo alone when space is short. The Trends and Analytics titles no longer slide under the header.
- **Simulator: a simpler advanced panel**: a "This year's scenario" slider goes from a good year to a hard blow and shows what it changes, a second slider tests a change in spending, and the balance moves right beside them. Other settings fit in three lists and a field. Old advanced settings restart from Recommended mode.
- **Simulator: Salary raise model**: it adds a monthly gain and opens its form directly to enter the amount and date.
- **Cockpit: actual against forecast**: a card compares your balance with the forecast recorded for the period, over the pay cycle in personal mode and over the financial year in organisation mode. The forecast is recorded in the background as soon as the period starts, and the actual balance shows from that start. One sentence says where you stand, with a tolerance margin to avoid needless alerts. A guide compares your usual pace with what it would take to end at 0 €, or shows what can still be committed in organisation mode. The chart can be hidden and is collapsed by default on phones. "End of Cycle Forecast" is now "End of cycle, planned operations only", to say what it counts.
- **Organisation mode license**: the mode can no longer be turned on without a valid license, including through the API, and keys now carry the organisation and an identifier. Without a license, the app returns to personal mode, says so, and data stays untouched and accessible. Configuration gains an "Organisation mode and license" card: status, key entry, the license agreement to accept at activation, and a confirmation before deactivating. Organisation mode is temporarily off sale, for an indefinite period; existing licenses keep working.

## [1.3.0] - 2026-11-01

### Added & Improved
- **AI Assistant: Starter Questions 💡**: A new conversation shows four starter questions suited to its role (advisor, forecast, audit…); one click sends it, and changing the role updates them.
- **AI Assistant: Interface Guide & Smarter Documentation 🧭**: The assistant now knows where each feature is in OmniBank (an interface guide you can edit in Configuration › AI Assistant, with "Restore default"), so it can answer "where do I…" questions with the exact page and button names. OmniBank's documentation is only added when you ask how something works — no longer for every question that mentions "accounts" or "budget" — and a follow-up question ("and if I already reconciled it by hand?") keeps the topic of the conversation.
- **AI Assistant: Layered Prompt & Behaviour Settings 🤖**: The assistant's instructions are rebuilt in layers — an editable personality (Configuration › AI Assistant, with "Restore default"), the conversation role's mission, fixed operating rules and the live context — and a "Final prompt preview" shows exactly what is sent to the model, layer by layer, with its size. Answers are shorter and more direct, always use « vous » and French amounts (1 234,56 €), never mention internal tool names, and no longer prepare transfers or changes you did not ask for: actions are offered first and prepared once you agree, never twice for an operation that already exists. When the assistant says it prepared an action without actually doing it, it is asked to do so (instead of a guessed card), or the answer says the action could not be prepared.
- **Mobile Redesign 📱**: Bottom tab bar, compact two-line operation cards, a full-screen operation form (amount first, dropdown pickers, advanced fields folded) and a "⋯" menu for secondary actions. Journal and Historique get a compact header with a period button and a floating "+" for new operations.
- **Cockpit & Journal Navigation 🎛️**: The Cockpit is now the landing page and the former Dashboard is renamed "Journal". The full "Tableau de bord" is retired (saved views and old links open the Cockpit). The Cockpit gains a net worth card, and Trends now shows averages & pace and the top 6 expenses.
- **Navigation "Plus" Menu ⋯**: The top navigation no longer scrolls sideways on narrower windows: tabs that do not fit move into a "Plus" dropdown, and the active tab always stays visible.
- **Real Progress on "Relever en ligne" ⚡**: The button fill now follows the actual progress of the bank refresh instead of stalling halfway, and the 2-second pause after the last bank is gone.
- **Simulator Modes 🔮**: "Conseillé" (recommended defaults, matches the Cockpit forecast to the cent) and "Avancé" (all sliders).
- **Profile PIN & Backups 🔐**: A profile PIN is now enforced by the server (rate-limited, with a recovery code and a `python -m app.reset_pin` command). Global backups of PIN-protected profiles are encrypted. The Docker port is bound to localhost by default.

### Fixed & Ergonomics
- **Cockpit Cadence ⏱️**: The gauge now counts everyday spending as soon as it happens: upcoming card payments announced by the bank and expenses you recorded with a past date are included without waiting for reconciliation (it stayed at 0 €/day at the start of a cycle). During the first two days of the cycle, or with no spending yet, it shows "Not enough hindsight yet" instead of a misleading "-100% below average".
- **AI Chat Memory 🧠**: The "Memory" gauge now relies on the model's real token count and shows how close the conversation is to being summarized. Summarizing a long conversation no longer freezes the application, keeps the last two exchanges word for word, and no longer re-sends earlier summaries several times. The minimum context size is 16K (default 32K), and every AI feature uses the same value, so the model is no longer reloaded between them. Conversation titles are generated by the model again with reasoning models such as Gemma 4 (the simple title taken from the first question was always kept).
- **AI Assistant in English 🌐**: With the interface in English, the interface guide now quotes the English labels ("Accounts", "Import statement", "Fetch online"…) instead of the French ones, can be edited separately for each language, and follow-up suggestions and financial terms are no longer left in French.
- **AI Financial Dossier**: The suggested savings restitution date is now really the day after the paycheck (it was the paycheck day, so an existing return transfer was not recognised), and remembered facts are only shown to the user and conversation they belong to.
- **AI Assistant Reliability 🤖**: A data lookup that fails no longer aborts the whole answer (the assistant says that piece is unavailable and answers with the rest); answers no longer repeat their analysis after a lookup; the assistant no longer adds a guessed action card (such as a reversed transfer) next to the one it actually prepared; earlier reasoning is no longer resent to the model; tool steps no longer wait 0.8 s each. The background review now works on the conversation's own profile and no longer rewrites answers with the model.
- **Cockpit Forecast Anchoring 🎯**: Next-month income is based on regular salary and active recurring revenues, so one-off windfalls no longer inflate the forecast; the KPI is now labelled "Estimated Net Margin" with a clear breakdown.
- **Description Suggestions on Firefox Android ✍️**: The description field now offers suggestions (and pre-fills the category) on Firefox for Android.
- **Operation Form Lists 📋**: Account and category lists keep their direct-pick layout after switching from a narrow to a wide window, and the selected row stays readable (white text) while the list has focus.
- **Auto-Pilot Review Cards**: The Validate / Edit buttons stay right-aligned on narrow screens.
- **Vault Message**: The "vault unlocked" notice now shows the remaining days instead of a raw placeholder.
- **Readability & Touch Targets 👆**: Text in the Auto-Pilot and badges is no longer smaller than 12 px, Auto-Pilot buttons are easier to tap on phones, the Categories list on mobile uses larger edit/close/delete buttons (the redundant status column is hidden), and the Auto-Pilot decision journal on desktop has aligned columns and no longer shows badges touching labels.
- **Recurrences: Remembered View & Floating Header 🔄**: The Recurrences page now opens in the view you last chose (the Timeline button was highlighted but the table was shown), and the table / timeline headers stay visible while you scroll.
- **Floating Table Headers in Analytics 📊**: The column headers of the Analytics tables now stay visible at the top of the page while you scroll, and follow the horizontal scroll on phones.
- **Journal Opens on What Needs Reconciling 📒**: The Journal now scrolls to the oldest operation still to be reconciled instead of staying at the top, like the History page.
- **Denser Tables on Phones 📱**: The Recurrences timeline and the Analytics tables use smaller type and tighter side padding on phones so more months and columns fit on screen (the 12 px minimum is kept everywhere else).
- **Recurrences Timeline on Phones 📅**: Each month of the timeline is wide enough to show its full amount (no more cut-off "1800,00 €"), and the description column stays pinned while you scroll sideways.
- **Trends & Recurrences Tables 📈**: In Trends, the year comparison table now uses the full width under the chart instead of a crushed side column, and the chart is taller on phones. In Recurrences, the table gives the description its own space with all columns visible on a laptop, and on phones each recurrence is a compact two-column card (about 40% shorter).
- **Dialogs Polish 🪟**: Dialogs and wizards (operation form, bank review, rules editor, data cleanup toolbox, profile settings) no longer use text smaller than 12 px. On phones, the setup wizard progress row fits the screen, the cleanup toolbox header no longer runs off-screen, the changelog has more reading width and the profile settings stack currency and date format. The upcoming release is labelled "Upcoming version" instead of "Unreleased".
- **Readability on Every Page 🔍**: Budgets, Recurrences, Analytics, Accounts and the bank synchronisation screens no longer use text smaller than 12 px, and their action buttons are easier to tap on phones (44 px for account actions). On phones, the "Relever en ligne" button takes its own line and bank connection cards no longer leave an empty gap.
- **Analytics Tables Without Scrolling 📊**: The Analytics tables now show in full (no vertical scrollbar, and no horizontal one unless the columns would overlap), and the PDF export sizes its columns from the actual amounts so nothing is cut off; category names wrap instead of being shortened.
- **Configuration Redesign ⚙️**: The Configuration page is now organised in six sections (General, Profiles & access, Categorization, AI assistant, Backups & data, Advanced) with line icons. Bank matching rules have their own section, exchange rates are collapsed under Advanced, and restore / wipe actions moved into a collapsed "Danger zone". On phones the section tabs scroll sideways and the theme choices are compact, so the page is about half as long. The AI assistant section now shows whether the Ollama server is reachable, tucks creativity and context size under "Advanced settings", explains the model requirement in plain language and has its own card for periodic reports. On phones, bank matching rules are shown as cards instead of a squeezed table, action buttons are full width or at least 44 px, and the remaining emoji in titles and diagnostics buttons were replaced by line icons. Each bank rule now shows its actions with words on phones (Protect, Multi-category, Edit, Ignore, Delete), and technical wording such as "Smart Label" and "Pipeline Temps Réel" was replaced by plain French in the rules section.
- **Correct PIN Recovery Help 🔐**: The Configuration page no longer tells you to edit `profiles.json` by hand; it now explains the recovery code and the `python -m app.reset_pin` command.
- **Layout Fixes 🧱**: Bank names in the Accounts connection cards no longer wrap letter by letter, amounts in the Analytics tables are never cut off with "…", and the category type names are shown in the interface language.
- **Mobile Polish**: Budget suggestion buttons no longer overlap, the demo banner no longer covers content, and toasts appear above the tab bar.

## [1.2.11] - 2026-10-27

### Added & Improved
- **Instant View Switching & SWR Navigation Overhaul ⚡🚀**: Implemented Stale-While-Revalidate (SWR) patterns and parallelized data fetching across all views (Overview, All Operations, Analytics, Trends, Timeline, Recurrences, Budgets), achieving sub-380ms load times, non-blocking background refreshes, and instant warm returns while preserving strict rendering parity and zero console regressions.
- **Scoped Windowing & Server-Side Filtering Across Timeline and Recurrences ⏱️⚡**: Generalized targeted server-side filtering across the Dashboard Timeline (`timeline_window=true`: 120-day cycle window + all unreconciled operations) and Recurrence Manager (`has_recurrence=true`), dropping transaction payloads by over 90% and delivering instantaneous page renders while maintaining transparent, on-demand fallback to full history for older cycle deep-dives.
- **Server-Side Financial Cadence & Overview Loading Performance ⏱️⚡**: Replaced client-side iteration over thousands of transactions with a dedicated, cached backend endpoint (`/api/stats/rhythm`) computing historical clean daily/monthly averages with IQR outlier winsorization in under 1ms. Overview transactions now load instantly via `overview_window=true` (last 60 days + all unreconciled), reducing transaction payload by over 90% while rendering the Cockpit cadence gauge at its exact position on the very first frame without delay, jumps, or client-side recalculation lag.
- **Unified Operation Modal & Auto-Pilot Forecast Linking 🤖🔗**: Unified the transaction editing modal across the Dashboard, All Operations, and Auto-Pilot views. Users can now easily link any bank transaction to an existing accounting forecast with chronological candidate sorting, automatic smooth scrolling to selection and confirmation, directional account pickers, and live contextual switching into Auto-Pilot mode.

### Fixed & Ergonomics
- **Timeline Period State & Unreconciled Transactions Synchronization 📅🛡️**: Fixed an issue where browsing previous pay cycles (`◀`) persisted historical mode across page reloads via `ProfileStorage`, inadvertently masking unreconciled upcoming bills while the UI filter indicated "Période en cours". Initializing or selecting the active cycle now strictly synchronizes state back to cycle `0`, ensuring upcoming operations and total unreconciled balances always display accurately.
- **Cockpit Cadence Gauge F5 vs Navigation Parity (Zero F5) 🎯🔄**: Pre-resolved active account selection and profile preferences prior to launching dashboard requests, ensuring initial hard page reloads (<kbd>F5</kbd>) and view transitions consistently query the active account instead of falling back to unfiltered global metrics. Replaced background history download hacks with direct server truths, eliminating gauge needle snapping and value discrepancies.
- **Auto-Pilot Decision Traceability & Bi-Directional Unlink 🛡️↶**: Manual forecast linking now strictly preserves original engine confidence scores, source operation labels, actual expense debits, and human override tracking badges (`👤 Modifiée par l'utilisateur` and `🔗 Liée à : ...`) instead of falsifying an autonomous 100% engine match. Added a dedicated `[Délier]` action in the Decision Feed and synchronized global Action History undoing so reverting a link restores both transactions and decision logs in lockstep with zero reload needed (Zero F5).

## [1.2.10] - 2026-10-23

### Fixed & Ergonomics
- **Selective Recurrence Propagation (Diff-Based) 🔁🎯**: When editing a recurrent transaction with propagation enabled ("Toutes les futures (et le modèle)"), OmniBank now strictly propagates *only* the fields that were actually modified by the user (e.g., updating a category or label preserves individual transaction amounts, preventing exceptional amounts from inadvertently overwriting future occurrences and the template). Removed legacy automatic overwrites of recurrence template amounts upon single occurrence updates or reconciliation.
- **Atomic Cluster Undo & Redo for Propagated Recurrences ↶🔄**: Undoing an update that was propagated across a series now atomically restores the entire affected cluster (the source transaction, all future occurrences, and the template) back to their exact previous states. Full reactive DOM event dispatch ensures all open views update instantaneously without requiring a page refresh (Zero F5).

## [1.2.9] - 2026-10-23

### Added & Improved
- **Categorization Direction Guards & Data Cleanup Sanctuary 🏷️🛡️**: Enforced strict debit vs credit flow direction validation across smart-label rule resolvers, fuzzy pattern matching, and transaction edit dialogs. Income categories (such as "Remboursement") can no longer be mistakenly assigned to variable/fixed expense debits, and vice versa. Introduced smart contextual fallback suggestions (e.g. "Remboursements d'avances") and a transparent diagnostic breakdown in the Data Cleanup Toolbox with safe 1-click bulk re-categorization.
- **Auto-Pilot Review Queue False-Positive Elimination 🤖🔗**: Candidate forecast suggestions (`[🔗 Lier]`) are now strictly bypassed for transactions that are already reconciled or linked, eliminating false positive forecast suggestions on existing matched transactions.
- **AI Financial Assistant Savings Cushion & Balance Precision 💬💰**: Explicit breakdown between total liquid savings reserve (Livret A + LDD) and individual account balances in the assistant prompt briefing, preventing balance conflation during financial diagnostics.
- **Clutter-Free AI Reading Experience & Heading Badge Isolation 💬✨**: Markdown titles, table headers, and section headings (`h1`–`h6`) in assistant responses strictly suppress interactive financial entity pills for a clean visual presentation.
- **Production Docker Cache-Busting & Desktop Layout Hardening 🐳⚡**: Nginx static caching headers updated to `no-cache, must-revalidate` along with versioned CSS imports (`?v=83`), permanently eliminating stale browser caching across container updates on home servers (Unraid).
- **AI Assistant Tool Signatures & Streaming Stability 🛠️📜**: Harmonized parameter handling and aliasing across all 40 AI assistant tools. Calibrated low-threshold upward scroll detection during fast token streaming and ensured robust action recovery.

## [1.2.8] - 2026-10-22


### Added & Improved
- **AI Multi-Version Response Tabs & Background Auto-Correction 💬🗂️✨**: Responses support multi-version history (`v1`, `v2`, etc.) with sticky interactive tabs pinned to the message bubble. Users can toggle between regenerated variants, review background auto-corrections produced when omissions or missing technical actions are flagged by the background critic worker, and delete unwanted versions with 100% reactive switching (Zero F5).
- **AI Multi-Action Auto-Recovery & Condensed Syntax Support 💬🔄🪄**: The assistant dynamically recovers any missing planned transfers using both standard and parenthesized account notations without arbitrary caps, ensuring proposed strategies (e.g., bridge transfers + reconstitution) always generate interactive action cards.
- **AI Chat Auto-Scroll Toggle Switch & Tri-State Indicator 📜🎛️**: Introduced a dedicated toggle switch in the chat status bar displaying and controlling auto-scroll state (`ON`, `Débrayé`, `OFF`), with 1-click snap-to-bottom re-engagement and persistent preference storage.
- **AI Chat Upcoming Expenses Engine & Tool (`get_upcoming_expenses`) 🗓️💰**: Introduced a dedicated RAG tool allowing the AI assistant to query and rank upcoming scheduled bank debits, planned bills, and recurring payments over any horizon.
- **AI Live Briefing Payday Outflow Timeline & Annual Envelope Clarification 📋✨**: Live prompt briefing highlights the top scheduled debits due before the next scheduled paycheck, while annual budget envelopes are distinctly qualified.

### Fixed & Ergonomics
- **Auto-Pilot Live Sync Reactive Completion (Zero F5) ⚡🔄**: Resolved a regression where running a bank sync from the Auto-Pilote view remained permanently stuck in `"Relevé en cours..."` when scheduled syncing was inactive or timestamps remained identical. The polling tracker now evaluates the actual engine process state (`!isSyncing`), immediately re-arming countdowns and refreshing the review queue, decision feed, and KPIs without requiring a manual page refresh (<kbd>F5</kbd>).
- **Yearly Envelope Popover & History Navigation 🏷️🔍**: Budget entity popovers query operations across the full exercise year for annual envelopes instead of showing empty results restricted to the current month.
- **AI Completion Notification Suppression on Active View 🔔🔇**: Eliminated spurious completion notifications when the user is actively watching and reading the response.
- **Auto-Scroll Disengage Scroll Freeze on Response Completion 🛑📜**: Resolved an issue where auto-scroll was forcibly re-triggered to the bottom at the end of generation even after the user had scrolled up.
- **Executive Albâtre Chat Atmosphere & Light Theme Text Contrast 🏛️🎨☀️**: Replaced the stark white chat canvas with the theme's native warm sand/ivory background (`--bg-base: #f7f5f0`) and corrected unreadable white text on bold numbers, amounts, dates, and markdown headings in light themes.

## [1.2.7] - 2026-10-21

### Added & Improved
- **AI Chat Background Generation Resilience & Reload Recovery 💬🔄🛡️**: Ollama generation is now decoupled from the client HTTP connection via independent background workers. Refreshing (<kbd>F5</kbd>), navigating away, or closing the tab no longer cancels generation; the assistant completes its reasoning and tools, saves the message, and delivers a completion notification. Reopening the session automatically polls and renders the response. Added an explicit conversational generation cancellation endpoint (`/stop`).
- **Collapsible Thinking View & Stream Autoscroll Overhaul 💭🔽📜**: Model reasoning tokens (e.g. DeepSeek-R1) are neatly folded into a collapsible `<details>` disclosure collapsed by default for a clutter-free chat experience. Chat autoscroll remains firmly pinned during generation and seamlessly disengages upon upward scroll.
- **AI Financial Writes Traceability & Complete Undo Support (Zero F5) ↶🔄**: Deterministic action IDs prevent duplicate operations from double clicks. All assistant mutations (envelopes, recurrences, transactions, planned transfers) record full snapshots in `ActionHistory` for complete reversibility, reactive cache invalidation, and zero-reload UI updates (`omnibank:data-changed`).
- **Organisation Mode AI Security & Dynamic Token Budgeting 🏢👥🧠**: Enforced active user authorization and role checks on financial actions under Organisation Mode (HTTP 403 on invalid requests) with complete operator traceability. Dynamic context budgeting accounts for tool schema weight with 64K/128K presets and triggers an automatic forced tool-free synthesis round if iteration limits are reached.

### Fixed & Ergonomics
- **Transaction Category Suggestion Label Preservation 🏷️✨**: Operation descriptions are no longer overwritten with the category name when requesting an AI category suggestion.
- **Dashboard Skipped Operations Classification 📊🧹**: Recurrence occurrences marked as skipped (`is_skipped`) properly transition into settled history instead of lingering in upcoming operations.

## [1.2.6] - 2026-10-19

### Added & Improved
- **AI Financial Assistant Lifecycle Recurrence Closure & Stream Speedup 💬⏹️⚡**: The assistant can now cleanly close recurring bills upon conversational request, archiving contracts and purging future unreconciled debits while strictly preserving historical accounting records. Upgraded with real-time `is_closed` lifecycle awareness, natural phrasing without raw database IDs, 15s faster stream turns, and enhanced action proposal recovery for return transfers and closures.
- **Interactive Financial Entity Badges & 1-Click Action Recovery 💬🔄💳🪄**: Recurring templates and transactions mentioned by the assistant render as interactive badges (`🔄`/`💳`) with contextual breakdown popovers and 1-click navigation to recurrences or operation history. Detects missed action card emissions with an alert banner and reactive 1-click recovery.
- **Chat Conversation Management, Auto-Titling & Mobile Ergonomics 💬✨📱**: Chronological conversation grouping (`Aujourd'hui`, `Hier`, `7 derniers jours`, etc.), 3-5 word domain-aware auto-titling refined by local LLMs, 2-line title wrapping, inline renaming UX, on-demand AI title regeneration, permanent mobile three-dot menu (`⋮`), and 1-click batch deletion.
- **Auto-Pilot Decision Feed Harmonization & Full Reversibility ⏳🔒🔄**: Standardized visual status badges, audit reasons, and 1-click rollback actions across all automated engine decisions (recurrence skips/closures, budget sync, envelope enrichment, transfer linking). Human overrides are explicitly tracked with strikethrough typography and user-modified badges.
- **Cockpit Dynamic Modal Charts & Historical Alignment 📈🔄**: Overhauled modal trend charts to dynamically track daily account replenishments, salary inflows, and cycle forecasts landing on projected end-of-cycle balance. Progress gauges now render soft, unclipped halo glows on all display sizes.

### Fixed & Ergonomics
- **Auto-Pilot Manual Review & Threshold Safeguard 🛡️**: Adjusting the confidence threshold no longer retroactively re-flags reconciled or manually validated transactions as requiring review.
- **Auto-Pilot Mobile Layout & Settings Drawer 📱✨**: Optimized decision feed cards and autonomy settings drawer for screens ≤ 768px, eliminating text truncation and horizontal overflow.


## [1.2.5] - 2026-10-16

### Fixed & Critical
- **Auto-Pilot Fluctuating Recurrence & Variable Amount Reconciliation 🤖💡**: Enhanced Auto-Pilot reconciliation logic to accurately match recurring expenses with variable amounts or out-of-bundle charges (e.g. telecom or utility bills varying from the baseline forecast). Instead of creating a duplicate phantom forecast, the engine detects competing forecast collisions and routes the transaction to the Review Queue with a 1-click `[🔗 Lier]` action that auto-adjusts the planned amount and records audit history (`Auto-ajusté : X € → Y €`).
- **Review Queue Linking Traceability & Active Log Lifecycle 🔍🏷️**: Transactions verified and linked to planned forecasts via the Auto-Pilot review queue now distinctly display a `✓ Vérifiée & liée` badge with direct reference to the linked forecast (`🔗 Liée à : <Nom prévision>`) instead of remaining in a generic pending state. The corresponding Auto-Pilot decision feed seamlessly transitions to `LINKED_COMING` with 100% confidence.
- **Historical Reconciliation Deduplication Guardrail 🛡️🏦**: Resolved an issue in historical statement evaluation where newly synced transactions could falsely match older reconciled operations whose original bank ID was replaced, preventing duplicate entry creation during subsequent sync runs.

### Ergonomics & Reliability
- **Dashboard Bank Sync Staging Table Ergonomics 📐✨**: Resolved column overlapping in the unrecorded bank transactions staging table (`Statut`, `Date`, and `Description` collision) by allocating explicit column widths, responsive flex badge containers, and graceful text ellipsis. Eliminated unwanted horizontal scrollbars on desktop displays.
- **Hermetic Test Isolation & Production DB Protection 🧪🛡️**: Migrated chat planned transfer, bank sync tools, and maintenance tests to isolated in-memory SQLite databases (`sqlite:///:memory:` with `StaticPool`), strictly preventing automated test suites from writing or leaving test accounts and fixtures in active profile databases.

## [1.2.4] - 2026-10-16

### Fixed & Critical
- **Bank Sync Staging Lock & ID Theft Guardrail 🏦🛡️**: Resolved an issue where newer bank transactions with similar descriptions and amounts could preemptively match and hijack the database IDs of older, already-reconciled transactions during reverse-chronological statement evaluation. Implemented strict two-pass reconciliation (exact bank fingerprint `csv_id` pass first, followed by fuzzy/predictive matching) and added cross-contamination guardrails preventing any transaction with an existing bank ID from being stolen. Ghost operations previously stuck in the staging area (sas) due to local storage and sync state mismatches now resolve immediately.

### Added & Improved
- **Savings Restitution Planned Return Transfer 🔄💰**: Automatic detection of bridge transfers from savings to checking accounts with immediate assistant proposal and scheduling of the planned return transfer (`create_planned_transfer`) on the day following the scheduled paycheck, guaranteeing that emergency reserve funds are replenished.
- **AI Persistent Financial Memory (`ai_facts`) 🧠📌**: Added long-term contextual memory tools (`store_financial_fact`, `forget_financial_fact`) enabling the assistant to record finite constraints, temporary installments, or life events across sessions and actively factor them into financial briefings and envelope recalibrations.
- **Resilient Multi-Criteria Transaction Lookup 🛡️🔍**: Added robust fallback search (matching by normalized description, exact/close amount within 1 cent, and operation date) to `apply_transaction_correction` and `delete_transaction` in both assistant backend tools and interactive review modals, preventing errors when transaction IDs are missing or hallucinated.

## [1.2.3] - 2026-10-16

### Fixed & Critical
- **Bank Synchronization & 2FA Stream Fix 🏦**: Resolved a critical `UnboundLocalError` crash on real-time SSE stream endpoints (`/sync-stream` and `/test-stream`) that prevented interactive bank synchronization and two-factor authentication (2FA) verification prompts from loading.

### Added & Improved
- **AI Assistant Banking Boundaries & 1-Click Bank Sync Workflow 🤖**: Clarified assistant advisory boundaries (strictly read-only banking with zero external wire transfer execution), introduced conversational planned transfer recording (`create_planned_transfer`) to balance projected cash flow, added 1-click direct online bank statement sync (`trigger_bank_sync`) without modal overhead, added resilient name-based fallback resolution for budget envelopes and recurrences, and updated the assistant capabilities modal and documentation.
- **Dedicated Data Cleanup & Health Toolbox 🧹**: Consolidated fragmented maintenance buttons into a unified diagnostic modal (`#dataCleanupModal`) featuring automated pre-analysis with real-time scan animations, health status pastilles (`✓ Conforme` vs `⚠️ X suggestions`), and interactive remediation. Introduced a new **Abandoned Recurrences Detection Tool** that detects inactive or zeroed-out recurring templates (e.g., stale monthly/yearly charges), provides 1-click template closure, and purges future phantom unreconciled transactions while safely preserving historical records.
- **Auto-Pilot Suspected Duplicate Ingestion & Review Queue Harmonization 🤖**: Routed incoming bank transactions with suspected forecast duplicates directly into the Auto-Pilot Review Queue (`needs_review=True`) with pending reconciliation status instead of diverting them into the legacy Bank Sync Sas. Ensured candidate forecasts within 30 days are detected with 1-click merging (`[🔗 Lier]`), automatic reconciliation upon validation (`[✓ C'est OK]`), and enhanced audit traceability (`AUTO_COMMIT_SUSPECTED_DUPLICATE_PENDING_REVIEW`).
- **Interactive Cockpit Modal Charts 📈**: Added temporal mini-charts inside Cockpit detail sheets (Cadence, Disposable Income, Reconciled Expenses, Balance Projection) with context-adapted visual curves, dynamic period selectors (Current Cycle/Month, 30 Days, 3 Months, Quarter, Fiscal Year in Organisation Mode), and strict privacy mode masking.

### Performance & Ergonomics
- **Table Layout Stability & Zero-Shift Button Transitions 📐**: Fixed layout shifting across tables (Auto-Pilot review queue, Overview operations, Bank Sync review, and desktop ghost tables) by enforcing `table-layout: fixed` and constraining action columns. Dynamic button expansions (e.g., inline forecast link confirmation `[Lier à la prévision ? ✓ Oui ✕]`, reconciliation state toggles) now smoothly truncate intermediate description text while keeping rightmost action buttons rock-solid, fully visible, and unclipped.
- **Mobile Bank Sync Review Ergonomics 📱**: Redesigned the transaction review and statement consultation modal for compact mobile screens (iPhone SE). Restructured footer buttons into an ergonomic two-tier layout preventing label clipping, compacted the statement consultation banner (from 219px to 83px) to reveal transaction cards, halved card height to fit multiple operations per screen, and enabled responsive multi-line wrapping for bank delta alerts.
- **Docker Resource Optimization ⚡**: Upgraded live reload engine with native `watchfiles` and scoped file watching to the application source directory, significantly cutting idle CPU overhead. Suspended background notification polling when the browser tab is hidden.

## [1.2.2] - 2026-10-13

### Fixed & Improved
- **Auto-Pilot Anti-Duplicate Safeguards 🤖**: Prevented silent auto-commit of new entries when an unreconciled forecast of the same amount already exists, avoiding cash flow projection distortions.
- **Pending-to-Confirmed Debit Continuity 🏦**: Added a life-cycle transition bonus and dual textual matching (`description` + `raw_description`), enabling confirmed debits to match pending authorizations even when bank labels vary.
- **Merchant Acronym Matching 🏷️**: Extended Smart-Label token matching to 3-letter acronyms (`CTM`, `LCL`, `EDF`) without relaxing geographic collision safeguards.
- **Rollback Confirmation Fix 🔄**: Fixed asynchronous modal promise handling in Auto-Pilot decision and batch cancellation, ensuring "Annuler le lot" and "Annuler" trigger immediate rollback and reactive UI updates.
- **Next Month Outlook Modals 🎛️**: Added interactive detail breakdown modals to the Cockpit "Cap sur le mois prochain" tiles.
- **History & Cockpit Totals Alignment 📊**: Included account-level outgoing transfers in the pre-payday unreconciled filter, aligning Operations view totals with Cockpit metrics.

## [1.2.1] - 2026-10-12

### Fixed & Improved
- **Auto-Pilot Recurrence Preservation 🤖**: Linking a review transaction to another forecast now preserves legitimate recurring budget instances instead of deleting them.
- **Pending Bank Authorizations Guardrail 🏦**: Restricted the search window for bank-announced pending operations to ±7 days, preventing pre-authorizations from mistakenly matching against next month's forecasts.
- **Review Queue Clarity & Mobile Ergonomics 📱**: Replaced ambiguous buttons with explicit "Valider" and "Lier" actions, added an inline confirmation prompt, and eliminated horizontal scrollbars on mobile devices.
- **Tailscale & Local Host Validation 🔒**: Allowed dotless local hostnames in DNS rebinding protection middleware for seamless private LAN and Tailscale access.
- **CSV Import Privacy 🔒**: Removed leftover diagnostic logging in bank statement analysis.

## [1.2.0] - 2026-10-10

### Added & Improved
- **Auto-Pilot Control Center & Autonomous Banking Operations 🤖⚡**: Hands-free transaction recording, high-certainty auto-reconciliation, candidate recurrence forecast linking, dynamic budget envelope discovery/recalibration, in-situ uncertainty review queue with 1-click confirmation (`[✓ C'est OK]`), and instant 1-click decision or cycle batch rollback.
- **Overview Cockpit Mode & Analog Spending Pace Gauge 🎛️⏱️**: Dual display toggle ("Cockpit" vs "Full"), analog needle meter calibrated in €/day with chromatic arc, secondary planned progression arc depicting announced debits, compact "Next Month Outlook" forecast banner, and streamlined toolbar.
- **What-If Financial Projection Simulator 🔮📈**: Multi-month cash flow forecasting with Brownian confidence cones, customizable expense seasonality (summer/holiday peaks), neutral internal transfers, and persistent settings.
- **Organisation Mode AG Financial Report & Live A4 Multi-Page Preview 🏛️📄**: Split-view export modal rendering discrete physical A4 paper sheets with cut guidelines, drag-and-drop page break insertion, non-profit AGM & General Ledger accounting presets (Operating Statement, Cash Runway, dual Treasurer/President approval block), and strict print engine isolation.
- **Zero-F5 Real-Time UI Reactivity 🔄⚡**: Instant background sync and cross-view DOM updates across Operations, Cockpit, Timeline, Budgets, and Recurrences without manual page reloads.
- **Historical Fingerprint Safeguard & Banking Guardrails 🛡️🏦**: Overlap analysis preventing statement inversions, cross-batch transfer auto-linking, and fractional installment auto-lifecycle (Alma, Klarna, Oney).
- **Offline Knowledge Base & Cognitive Assistant RAG 🧠📚**: 100% local documentation covering financial rules, math formulas, and 37 localized assistant tools with bilingual badges.
- **Mobile Ergonomics & Harmonized In-App Dialogs 📱✨**: Unified modal headers, pinned footers, touch-friendly dismiss headers, and dynamic viewport height containment.

### Fixed & Hardened
- **Security & Network Hardening 🔒🌐**: Patched core dependencies (0 CVEs via `pip-audit`), implemented DNS rebinding protection with seamless Tailscale and LAN private network support, and sealed configuration endpoints against license key tampering.
- **Simulation & Forecast Precision 🧮**: Synchronized Cockpit forecast metrics with Simulator preferences and fixed timezone boundary drift.
- **Privacy Mode Blurring 🙈**: Complete masking of monetary values across Cockpit subtitle metrics, account selectors, and budget badges.
- **UI & Mobile Touch Controls 📱**: Fixed button sizing on small screens, prevented modal overlap on initial load, and restored master password modal structure for vault unlock.
- **Smart Category & Merchant Matching 🏷️**: Prevented city name token collision and ensured learned rules originate from user interventions.

## [1.1.8] - 2026-09-10

### Improved
- **Faster Bank Synchronization (Crédit Agricole) ⚡**: Online statement retrieval is now up to 2× faster by reusing authenticated sessions and stopping pagination early once all relevant transactions have been collected.

### Fixed
- **Vault Unlock & Sync Flow Consistency 🔐**: Restored reliable behavior when clicking "Relevé en ligne" — vault unlock prompt, cross-browser session re-authorization, and force-sync now work correctly in all scenarios regardless of anti-spam cooldown state.

## [1.1.7] - 2026-09-10

### Added & Improved
- **Forced Manual Bank Sync & 2FA Auto-Prompt 📱**: Manual clicks on 'Relevé en ligne' now immediately force online synchronization (bypassing the 3-hour automated background cooldown), automatically surface the interactive 2FA modal when strong customer authentication is required (e.g. Crédit Mutuel, Crédit Agricole), and auto-close upon mobile approval. Added persistent Woob storage to preserve 90-day SCA session tokens.
- **Desktop Startup Resilience & Double Packaging Smoke Tests 🛡️**: Introduced automated dual-stage smoke tests (sidecar `/api/health` validation + post-build administrative MSI extraction test) to guarantee 100% functional release bundles, added a startup failure recovery screen with direct diagnostic logs and fallback release download link, and secured sidecar runtime assets in versioned packaging specs.

## [1.1.6] - 2026-09-09

### Added & Improved
- **100% Offline Zero-Cloud Privacy 🔒**: Fully decoupled all external CDN assets (Chart.js, KaTeX, Marked.js, DOMPurify, fonts, flags) into local offline bundles. OmniBank now operates entirely offline with zero third-party network requests.
- **Live AI Processing Animations in Review Cockpit 🧠✨**: Transactions undergoing local AI classification now display a subtle purple shimmer and live status badge (`🧠 AI Analysis...`), smoothly flashing green once smart categories and clean labels are populated.
- **Smart Single-Pass AI Analysis 🛡️**: The review cockpit now runs automatic local AI categorization only once upon transaction discovery, permanently preserving user edits and category choices across modal openings.
- **Contextual Origin Badges 💡**: Added explicit badges and tooltips (`✨ Local AI`, `🤖 Learned Rule`, `🛡️ Manual Rule`, `🕒 History`, `🔀 Multi-Category`) so you always know where transaction suggestions originate.
- **Organization Mode Session Lock 🏢🔒**: Added a manual 1-click "Lock session" action in the organization user switcher, instantly returning to the user selection splash screen to protect shared workstations.
- **Backend Architecture & Smart Label Modularization ⚡**: Modularized smart label engine into 6 domain-focused modules and streamlined AI chat router through `ChatOrchestrator`, improving maintainability and code structure with 100% test coverage.
- **Performance & Startup Optimization ⚡**: Instant application boot and fast profile switching (<1ms) thanks to a streamlined database engine and modular frontend architecture.

### Fixed
- **Bank Sync Failure Alerting 🔔**: Bank sync errors now trigger a prominent red toast notification with a 1-click shortcut to the notification drawer, and sync buttons immediately reflect error status instead of prematurely indicating success.
- **Bank Outage & Maintenance Differentiation 🏦**: Improved connection diagnostics to clearly distinguish between temporary bank-side maintenance/outages and actions requiring user intervention.
- **Interactive AI Chat Corrections 💬**: Fixed raw JSON blocks leaking into chat responses, enabling smooth 1-click interactive approval for transaction adjustments suggested by the AI assistant.
- **Cash Flow Simulator Accuracy 📈**: Corrected salary revenue filtering so recurring paychecks and seasonal bonuses are reliably factored into long-term cash flow projections.
- **Merchant Name & P2P Transfer Cleanup 👤**: Prevented payment provider names (Wero, Paylib, Lydia) from overwriting actual sender/recipient identities or wiping custom notes.
- **Multi-Page PDF Reports 📄**: Resolved PDF export truncation to ensure complete, multi-page financial statements with clean page breaks and no overlapping UI elements.
- **Analytics View Filters & Toolbar 📊**: Fixed table headers overlapping the filter bar in the Financial Analytics view, and automatically hid the inactive period dropdown when custom dates are selected.
- **Sidebar Loan Carousel 🏦**: Hid carousel arrows when no loan accounts are configured, preventing confusion with checking accounts.
- **Diagnostic Version Accuracy 🏷️**: Fixed system diagnostics to report the accurate running application version in desktop builds.

## [1.1.5] - 2026-09-09

### Added & Improved
- **Autonomous Direct Expense Auto-Commit (Auto-Pilot Stage 3) 🚀**: Unambiguous incoming transactions with certified high-confidence categorization are now automatically recorded directly to accounts with reconciliation dates, audit trail logging, and complete rollback capability when Auto-Pilot is active. Multi-category and provisional merchants strictly remain in the review cockpit for human review.
- **AI-Assisted Review & Live Progress Feedback 🧠**: The review cockpit now automatically queries local Ollama AI in the background to suggest smart categories and clean merchant names for uncategorized transactions, with distinct provenance badges (`🛡️ Manual Rule`, `🤖 Learned Rule`, `🕒 History`, `🔀 Multi-category`, `🤖 AI Suggestion`) and a non-blocking animated status banner.
- **Frictionless Statement Import Dropzone 📥**: Statement imports where 100% of transactions are autonomously handled by Auto-Pilot now automatically close the upload dialog and display a celebratory toast summary, refreshing account balances and eliminating empty review dialogs.
- **Smart Label Simulation Sandbox & Reversible Rules 🧪**: Added an interactive test sandbox directly in settings allowing real-time simulation of merchant recognition, rule matching, and local AI fallback. Manual rule protection and multi-category mode are fully reversible with 1-click toggles and instant undo support.
- **Bank 2FA Requalification & Background Sync Management 📱**: Bank connections requiring two-factor authentication now display contextual `"Validate on smartphone"` actions with dedicated notifications. Application startup is fully decoupled from background AI reporting for instant boot.

## [1.1.4] - 2026-09-07

### Added & Improved
- **Reactive Bank Synchronization on Vault Unlock 🔓**: Unlocking the credential vault now immediately triggers an automated bank sync in the background when enabled.
- **Passive Vault Unlock Option 🛡️**: Users can opt to unlock the vault without initiating network requests, providing complete control over when banking servers are contacted.
- **Persistent 3-Hour Anti-Spam Cooldown ⏱️**: Added a persistent cooldown guard across application restarts to prevent rapid polling of banking servers while preserving manual force-sync capabilities.
- **Strict Chronological Woob Transaction Sorting 📅**: Ensured raw bank transactions and upcoming movements are sorted chronologically ascending prior to multi-pass reconciliation.
- **Mobile-Responsive Bank Connection Cards 📱**: Redesigned bank connection cards with a flexible layout that prevents content squishing and text overlapping on mobile displays, providing dedicated full-width error banners and 36px touch-friendly actions.

### Fixed
- **Mobile Navigation Drawer Feature Toggles 📱**: Fixed an issue where feature buttons (Simulateur, Vue d'ensemble, Chat IA) remained visible in the mobile navigation drawer even when disabled in settings due to CSS `!important` overriding inline style rules.

## [1.1.3] - 2026-09-06

### Added & Improved
- **Unified Sync & Statement Import Workflow 🔄**: Integrated online banking connection and statement file import into a single streamlined modal with a shared, persistent staging area (Review Cockpit).
- **Per-Account Statement Import Action 📥**: Added dedicated import buttons directly in the accounts table, allowing statement file loading for any account at any time.
- **Review Cockpit Sub-Account Badges 📊**: Displayed live pending operation count badges on individual account tabs within the staging review modal.
- **Compact & Responsive Accounts Table 🖥️**: Reorganized the accounts table into 6 dedicated columns (`NOM`, `TYPE`, `ALIMENTATION`, `SOLDE INITIAL`, `SOLDE ACTUEL`, `ACTIONS`) with inline interactive color dot and compact 24px action buttons to eliminate overflow on constrained displays.

### Fixed
- **Startup Freeze in Organisation Mode 🚀**: Fixed an issue where the initial splash screen overlay blocked access to the profile selection modal on fresh desktop launches, and added a 5-second failsafe to prevent infinite loader locks.
- **Bank Statement Balance Rows Exclusion 🛡️**: Automatically detected and filtered out statement summary balance lines (e.g. "Solde au DD/MM/YYYY") from transactions to prevent ghost entries.

## [1.1.2] - 2026-09-06

### Added & Improved
- **Persistent Staging Area & Review Cockpit 💾**: Pending bank synchronization operations and imported statements (CSV, Excel, AI) now persist across application restarts in both Tauri and Docker.

### Fixed
- **Overview Planned Income Mention 💡**: Restored the expected income indicator under "Reste à vivre" on the Overview card, keeping it consistent with the sidebar regardless of account selection.

## [1.1.1] - 2026-09-05

### Fixed
- **Crédit Agricole Synchronization (Docker & Fresh Installs) 🏦**: Resolved `Element ['clientId'] not found` errors by ensuring compatibility hotfixes persist through dynamic module installations, recursive client ID extraction, and pre-warming bank connectors at startup.
- **Pending Sync Balance Indicator 💡**: Unified balance status detection across the dashboard queue dock, overview cards, and review modal. When pending operations in the queue will resolve the balance difference, an intuitive "Conforme après validation" badge is displayed instead of an alarmist red discrepancy alert with an unnecessary adjust button.

## [1.1.0] - 2026-09-05

### Added & Improved
- **Modern Interactive Setup Wizard 🪄**: Redesigned first-launch onboarding assistant with live theme switching, master profile & PIN security configuration, clear account setup choices (manual, file import, or bank sync), salary cold-start automation, and 1-click demo data discovery.
- **Universal Permissive Search & Accent Insensitivity 🔍**: Standardized search across all views (Operations, Timeline, Overview, Settings, Notifications, Bank Sync, and Categories) to ignore accents, case, and comma/dot number formats, with multi-word matching in any order.
- **Executive Themes (Titanium Dark & Albâtre Light) 🏛️**: Introduced slate-metallic satin and warm luxury ivory/bronze themes with precision bento styling across all views.
- **Tabbed Settings & Live Theme Previews ⚙️**: Reorganized configuration into clear categorical tabs with instant search and interactive palette mockups.
- **Mobile Experience & Unified Button Standards 📱**: Redesigned navigation drawer, streamlined currency rates card, and harmonized all mobile touch buttons to a clean 36px standard.
- **Pending Bank Sync Dock & Action Tooltips ⚡**: Added pinned pending operations banner with hover tooltips detailing affected operations, replaced on mobile by an on-demand review badge.
- **Automatic Mobile 2FA Detection 📱**: Bank synchronization now automatically detects smartphone approval in real time, advancing the screen seamlessly without requiring manual clicks on PC.

### Fixed
- **Theme Modal Borders & Spacing 🎨**: Fixed accent hairline clipping and restored proper padding and contrast across modal cards and profile selectors in Titanium themes.
- **App Version Badge 🏷️**: Fixed header version badge initialization to immediately display the full version upon launch.
- **Startup Splash Screen Logo 🖼️**: Embedded the application logo into the desktop startup loader (`loading.html`), eliminating missing image placeholders during backend initialization.
- **Master Profile Bank Sync Isolation 🔒**: Strictly isolated bank statement previews and pending review caches between master profiles, preventing transaction leakage when switching profiles.
- **Bank Sync Finalization ⏱️**: Fixed a timestamp recording error that prevented connection cards from showing their successful sync status and last sync date.
- **Mobile Scrolling Stability 📱**: Eliminated rapid scroll jumping and bouncing when browsing transaction cards on mobile devices.
- **Zero Notification Badge 🔔**: Notification counter is now cleanly hidden when there are 0 unread alerts, only displaying when active notifications exist.
- **Mobile Viewport Overflow 📐**: Eliminated global horizontal and vertical scrollbars on compact mobile screens down to 320px.
- **Crédit Agricole Synchronization 🏦**: Restored automatic sync compatibility with updated bank portal workflows.
- **Sticky Headers & Action Buttons Alignment 🖥️**: Re-attached table headers flush to toolbars without seams and aligned row actions cleanly.
- **Real-Time Vault Status Refresh 🔐**: Unlocking the credential vault immediately clears lock banners without requiring a manual reload.

## [1.0.99] - 2026-08-31

### Added & Improved
- **Planned Income Impact on Key Financial Indicators 💡**:
  - Added secondary indicators on Overview Hero cards and Sidebar summary cards ("Reste à vivre" & "Risque découvert") to display the positive impact of expected receipts within the active period (e.g. `+287,50 € prévus (→ -18,28 €)` and `Couvert (+287,50 €)`).
- **Intelligent Spending Cascade & Cold Start Support 🔄**:
  - Implemented an automatic 3-tier fallback engine (observed history, active budget envelopes, or prudential salary ratio) delivering reliable financial forecasts and Reste à Vivre calculations even on brand-new or low-history profiles.
- **Enhanced Interactive Badges & Budget Parity 🔮**:
  - Interactive chat badges now seamlessly adapt to past, present, and future periods with dedicated planned badges (`🔮 M/YYYY (Prévu)`), instant navigation to the corresponding budget month, and strict 100% amount parity with the Budgets view.
  - Resolved badge persistence on browser refresh (F5).
- **Multi-Cycle Forecasting & Financial Integrity Audits 📈**:
  - Improved multi-month paycheck projections across 30, 60, and 90-day horizons.
  - Added specialized integrity auditing tools for the AI assistant to pinpoint long-unreconciled items and uncategorized operations.
- **Polished Markdown Tables in AI Chat 📊**:
  - Modern, responsive styling for AI-generated comparison tables with clear contrast headers and tabular alignment.

## [1.0.98] - 2026-08-30

### Added & Improved
- **Historical Snapshots for AI Interactive Badges 📸**:
  - Captured point-in-time financial snapshots (spending, limit, balance, and recent operations) at the exact moment each AI response is generated, ensuring entity badges (budgets, accounts, categories) remain historically faithful when reviewing past conversations.
  - Contextualized quick-action buttons in popovers ("Open in Budgets", "View Operations") to automatically navigate and pre-filter by the message's historical period (`YYYY-MM`).
  - Implemented seamless fallback to live metrics for pre-existing conversations without snapshots.
- **Mobile-First AI Assistant Experience 📱**:
  - Overhauled AI chat modals (AI Memory and Tool Capabilities) into responsive vertical cards and bottom sheets on mobile viewports (<= 768px).
  - Integrated smart popover positioning with automatic upward flipping when space below the badge is constrained.
  - Connected mobile virtual keyboard resize handling via `VisualViewport` API and `interactive-widget=resizes-content`.
  - Added full 2-row responsive header with dedicated role selector for compact mobile screens.
- **Accounting Grounding & Reconciliation-Aware AI Audits 🏦**:
  - Enriched anomaly and duplicate detection (`detect_anomalies_and_subscriptions`) with bank reconciliation awareness, distinguishing between genuine bank statement debits (reconciled) and unverified manual/phantom duplicates.
  - Implemented strict accounting impact evaluation rules requiring the AI to compute and state concrete financial consequences on bank balances, budget envelopes, and Reste à Vivre before proposing modifications or deletions.
  - Fixed action parser in chat interface to reliably convert empty update objects into interactive deletion review cards.
- **Unified Contextual Back Navigation 🔙**:
  - Added a dedicated Back button (`⬅️ Retour`) in the **Budgets** view header when navigating from AI Chat, Overview, or History, allowing instant one-click return to the originating view.
  - Harmonized the Back button in **History** (`Historique`) with the application's modern toolbar button styling (`.btn-secondary`), fixing visual inconsistency and title font inheritance.
- **Streamlined History View (Audit & Database Focus) 📋**:
  - Removed the unrecorded online bank sync banner ("Opérations en ligne non enregistrées") from the **History** view, keeping it exclusively focused on recorded database transactions and audit, while preserving daily synchronization workflows on the **Dashboard** (Journal).
- **AI Memory & Missing Tool Groups 🧠**:
  - Added dedicated Memory tool group (`store_financial_fact`, `forget_financial_fact`) and updated tool capability catalog to reflect all 33 available AI functions.

### Fixed
- **Chat Action Parsing & Raw JSON Prevention 🧩**:
  - Fixed regular expression in chat renderer to cleanly capture transaction deletion action blocks without leaking raw JSON objects into markdown responses.
- **Chat View Double Scrollbar 📐**:
  - Eliminated duplicate outer container scrollbar in the AI Chat view by constraining `.app-main` overflow during active chat sessions.
- **Filter Dropdown Layering (Z-Index) 🎛️**:
  - Fixed category and filter dropdown menus rendering underneath the sticky period banner on Dashboard view.
- **Dynamic In-App Changelog Updates 📋**:
  - Implemented automatic changelog cache invalidation via file modification timestamps so newly published release notes appear immediately without requiring a backend server restart.
- **View Header Icon Duplicate 🎨**:
  - Removed duplicate chart icon in the Financial Summary (Synthèse financière) view header.

## [1.0.97] - 2026-08-30

### Fixed
- **Sticky Table Headers & Scroll Fluidity 📐**:
  - Restored seamless sticky positioning for table column headers on Dashboard and History views, ensuring headers stay properly pinned beneath the action toolbar during vertical scroll without rendering in the middle of the table.
  - Resolved mouse wheel scrolling freeze and jump issues on the History view by computing virtual table offsets dynamically via viewport bounding boxes.

## [1.0.96] - 2026-08-30

### Added & Improved
- **Unified Tablet & Mobile Experience 📱**:
  - Synchronized responsive mobile view switching across the entire application at a single, consistent breakpoint (1024px) for seamless navigation on tablets (iPad, Galaxy Tab) and split-screen desktop windows.
  - Revamped Dashboard and History toolbars into an ergonomic 2x2 grid on mobile viewports for instant single-tap access to all 4 primary actions without horizontal scrolling.
  - Overhauled Overview (Vue d'ensemble) with adaptive controls, mobile-optimized hero metric cards, responsive financial rhythm controls, and auto-stacking trend charts.
  - Adaptive action buttons on desktop and tablet screens that automatically use compact icon buttons (`✏️`) when screen space is tight.
  - Full mobile screen support across all dialogs and modals (Bank Review, CSV Export/Import, Bank Mapping, Paycheck Overrides).

### Fixed
- **Table Layout & Viewport Containment 📐**:
  - Eliminated horizontal overflowing and clipped action buttons in Dashboard, History, and Overview tables on intermediate laptop and tablet screen sizes.
  - Fixed bulk reconciliation button text clipping on mobile viewports.

## [1.0.95] - 2026-08-29

### Added & Improved
- **Harmonized Header Toolbars & Filter Grids 📐**:
  - Clean 2-row layout across Dashboard and History separating top action buttons (*Columns, Import Statement, Online Sync, New Operation*) from search and filter pills.
  - Sticky header container keeping search and filters readily accessible at any scroll depth without blocking table headers.
- **Mobile Viewport Ergonomics & Modal Responsiveness 📱**:
  - Comprehensive mobile overhaul across all application dialogs (Paycheck history/override/candidates, CSV Export & Import, Bank Sync Account Mapping, and Budget Envelope creation) ensuring zero horizontal clipping on smartphones (360px+).
  - Modern mobile UX complying with Apple HIG & Material 3 standards (comfortable 13–14px typography and 36px touch targets).
  - Smooth horizontal swipeable filter chips bar, reclaiming over 120px of vertical space for transaction lists on smartphones.
- **Unified Select Dropdowns & Complete Localization 🌐**:
  - Cohesive modern pill-styled dropdowns across Overview, Trends, Dashboard, and History views.
  - Full internationalization audit resolving missing translation keys across all modules (FR/EN).
- **Financial Rhythm & Averages Badges ⏱️**:
  - Discreet real-time statistics strip in the Overview view displaying your average **Income**, **Fixed Expenses**, **Variable Expenses**, and **Net Flow**.
  - Dual segmented selectors to instantly customize the **analyzed timeframe** (*All, 1 year, 6 months, 3 months, 1 month, 1 week*) and **display cadence** (*Month, Week, Day, Hour*).
  - Instant in-memory recalculation with account filtering and privacy blur support.
- **Notification Archiving & Search 🔔**:
  - Keep notifications organized with separate **Active** and **Archived** tabs.
  - Search notifications in real time and group them by date or category with collapsible sections.
  - Easily archive, restore, or bulk clear notifications.
- **Multi-Device & Remote Access 🌐**:
  - Clear server vault status indicators and streamlined device authorization when accessing OmniBank from a secondary device or Docker instance.
- **Real-Time Sync Feedback ⏱️**:
  - Smoother bank sync progress indicator that accurately reflects background scraping and delivers notifications instantly upon completion.
- **Refined Review Cockpit 📥**:
  - Cleaner table layout with non-breaking status badges.
  - Smart balance discrepancy banner that automatically hides the manual adjust button when selected transactions already balance your account.
- **Clearer Accounting Statuses 🏷️**:
  - Harmonized transaction and balance labels throughout the app (*"Rapproché"*, *"En attente"*, *"À ajouter"*).
- **Security & Data Robustness 🛡️**:
  - Hardened database operations and backup restore safeguards for seamless data protection.
  - Reinforced network and file upload safety checks across all views.

### Fixed
- **Overview Row Highlight 🎨**:
  - Fixed a visual box glitch when highlighting newly added or edited transactions in the overview table.

## [1.0.94] - 2026-08-27

### Fixed
- **Recurring Operations Reconciliation Matching Priority 🎯**:
  - Fixed a bug where recurring transactions (e.g. monthly subscriptions like Google One, Netflix, rent) debited in the bank were falsely matched with the *previous month's* already reconciled transaction instead of the *current month's* pending forecast.
  - The reconciliation engine now simultaneously evaluates both pending predictions and already reconciled entries and compares their confidence scores, ensuring that close un-reconciled forecasts take precedence over distant past duplicates.
  - Automatically persists the unique bank hash (`csv_id`) on matched database records upon review confirmation for instant, 100% exact matching on subsequent synchronizations.

## [1.0.93] - 2026-08-26

### Added & Improved
- **30-Day Extended Reconciliation Window & Temporal Matching 🎯**:
  - Expanded reconciliation search window up to 30 days in the past for both already reconciled and planned transactions, allowing accurate matching when bank statement dates deviate significantly from manual entries.
  - Fine-tuned temporal scoring metrics (16-30d interval) guaranteeing that exact amount matches within the 30-day range automatically reach the reconciliation threshold.
- **Conformant Balance Auto-Exclusion 🛡️**:
  - Automatically identifies and excludes old unmatched transactions (>15 days) when the bank and local reconciled balances are already strictly balanced, preventing holding queue clutter.
- **Persistent Transaction Dismissal & Instant Restore ↩️**:
  - Operations dismissed with `✕` are now persistently saved in profile configuration.
  - Added an instant `↩️ Rétablir` (Restore) button in the Review Cockpit's "Ignored / Excluded" tab to restore accidentally dismissed transactions directly to active sync.
- **Polished In-App Notifications & Direct Review Action 🔔**:
  - Replaced technical `(s)` formatting with dynamic, natural singular and plural grammatical phrasing in French and English.
  - Added a direct `🔍 Examiner` action button on sync and import notifications to jump straight to the review cockpit in one click.
  - Added in-app notification support for manual statement file imports (CSV/TSV/OFX).
  - Fixed notification list container and badge rendering in the header menu.
- **Dynamic Account Replacement in Bank Synchronization Queue 🔄**:
  - Implemented automatic deduplication and dynamic replacement in the pending holding queue (`_PENDING_SYNC_DATA`): when importing a statement file (XLSX/CSV) or synchronizing online, the freshest account data replaces older records across all sources without duplicating account cards or balance bars.
  - Preserved bank balance records and discrepancy tracking bars in the Dashboard after committing reviewed imports, ensuring balance differences remain actionable until adjusted.
  - Fixed direct file import review flow (`⚡ Analyse Directe`), ensuring immediate opening of the Unified Review Cockpit for multi-account files.

## [1.0.92] - 2026-08-26

### Added & Improved
- **Multi-Criteria Reconciliation Matching Engine 🎯**:
  - Replaced the greedy first-come-first-served matching algorithm with a composite scoring system (0-100 pts) evaluating exact amount, asymmetric temporal proximity (0-35 pts), and normalized merchant/text similarity (0-25 pts).
  - Absolute priority matching on bank unique transaction identifier/hash (`csv_id`) prevents false match stealing across identical recurring amounts.
  - Tightened asymmetric matching window (-7d to +3d for confirmed debits) completely eliminates anachronistic matching where past bank debits would claim future planned forecasts.
  - Added an on-demand confidence score toggle badge (`🎯 Scores`) in the Bank Review Cockpit with explanatory tooltip, displaying color-coded trust levels (`🟢 85`, `🟡 55`, `🔴 42`) without visual clutter.
- **Improved Coming Operations Lifecycle ⏳**:
  - Preserved un-reconciled pending online operations (`is_coming`) across bulk commits, ensuring pending authorizations remain cleanly in the review queue until effectively debited.

## [1.0.91] - 2026-08-25

### Added & Improved
- **Time Horizon Selector in Overview 📅🔮**:
  - Added a responsive time horizon toggle (`📅 Current cycle / paycheck` vs `🔮 All forecasts`) to the "Operations to Reconcile" section in Overview, filtering actionable operations up to the next pay date vs all distant future recurrence projections.
  - Automatically persisted choice via `ProfileStorage` and `GlobalConfig` (`overview_horizon`).
  - Seamless adaptation for Organisation Mode (automatically hides the horizon selector and displays all forecasts without date filtering).
  - High-contrast active button styling with solid indigo accent theme and cache invalidation.
- **E2E Playwright Test Suite Stabilization 🧪**:
  - Stabilized all 18 Playwright end-to-end scenarios covering onboarding, CRUD, Unified Review Cockpit CSV import, multi-year trends, budget envelopes, simulator, category management, multi-profile PIN security, and reactive reconciliation.
  - Neutralized popup interference during automated test runs.

### Fixed
- **Tauri Desktop Black Screen After Changelog Popup 🖥️**:
  - Fixed a critical issue where the desktop app (Tauri WebView) would display a black screen after the changelog popup, caused by the restrictive Content Security Policy blocking CDN resources (Chart.js, fonts, etc.) in the WebView2 context.
  - Relaxed CSP to permissive mode since all traffic is strictly local.
  - Added `try/finally` safety net in `_initUI()` guaranteeing the UI container is always revealed even if initialization encounters an error.
  - Injected a fallback timer in `main.rs` that force-reveals the UI after 5 seconds as a last-resort recovery.
  - Increased WebView navigation wait from 200ms to 2000ms for reliable CDN script loading.

## [1.0.90] - 2026-08-25

### Added & Improved
- **Unified Multi-Account File Import (CSV/Excel) into Bank Sync Queue 📄↔📥**:
  - Automatically detects all distinct account and savings sections (Compte Courant, Livret A, LDD, etc.) within a single bank export file.
  - Deposits extracted transactions directly into the pending synchronization holding queue (`_PENDING_SYNC_DATA`, `conn_id = -1`, `📄 Relevé importé`), allowing immediate ghost operation management on the Dashboard and Overview.
  - Multi-tab review cockpit allows seamless account switching, individual exclusion, and zero-reload commit with full audit log tracking (`created_by: "Import Relevé"`).
- **Instant Smart Label Auto-Categorization without F5 🏷️**:
  - Made category auto-suggestion and description cleaning synchronous in `loadPendingSync()`, ensuring smart categories appear immediately when opening the Dashboard or Overview without requiring a manual page refresh.
- **Enhanced Manual Link Modal 🔗**:
  - Added live context hints displaying the original bank label (`🏦`) and matching database transaction label (`💾`) based on the selected resolution source.
  - Automatically resolves and populates the matching database category in the dropdown.
- **Global Row Highlight Animation ✨**:
  - Automatically highlights and scrolls to modified/created rows (`highlightRow`) across Timeline, Overview, and All Operations views after linking, validating, or editing ghost transactions.
  - Softened action icon button styling (`.btn-action-icon`) for a clean, unobtrusive look.

### Fixed
- **Statement Import Age Alert Precision**: Fixed false-positive "old statement" warnings by excluding planned future recurring transactions beyond today's date when checking statement freshness.
- **Ghost Transaction Dismiss Endpoint**: Fixed path parameter routing for single ghost transaction dismissals (`/api/bank-sync/dismiss-ghost/{csv_id}`).


## [1.0.89] - 2026-08-24

### Added & Improved
- **Visual Hierarchy & Color Harmonization 🎨**:
  - **Calmed Reconciliation Badges**: Replaced heavy neon green/purple solid gradients on matched transactions with subtle, premium tinted pills (`rgba(16, 185, 129, 0.12)`), preventing the table from feeling like a wall of bright green buttons.
  - **Reconciled Date Status**: Conformed reconciled operations now show a clean, discreet checkmark (`✔`) with neutral muted date text.
  - **Master Account Highlight & Pastille Visibility**: Added vivid account color pastille dots (`●`) inside all account badges across Dashboard, Timeline, All Operations, and the Bank Sync ghost balance bars, ensuring the master account's custom color stands out cleanly without competing against saturated neighbor elements.
  - **Discreet Table Row Actions**: Replaced permanent red `✕` delete buttons on every row with subtle ghost icon buttons revealed smoothly on row hover (`.row-actions-group`), eliminating the noisy vertical red strip on desktop.
  - **Strict Vertical Alignment on Action Buttons**: Reserved a dedicated invisible 26px placeholder for non-recurrent rows and standardized widths so duplicate, edit (`Modifier`), and delete buttons align strictly column-by-column across every row.
  - **Review Cockpit Column Balancing**: Expanded the Action column to 250px so helper descriptions stay on a single line and balanced the description column width.
  - **Ghost Row Smart Category Persistence 🧠**: Added in-memory session cache (`_ghostCategoryCache`) and unblocked Smart Label resolution so suggested categories (`Amazon`, etc.) remain visible even when navigating between tabs and reloading Dashboard data without requiring a full browser refresh (F5).
  - **Manual Link Modal Improvements 🔗**: Displayed original bank label (`🏦`) and custom account badge for DB candidates, and fixed category dropdown population and selection when linking operations.
  - **Unified Sync Banner Hierarchy**: Standardized primary vs secondary action buttons in the bank sync queue banner, softened `Soldes conformes` badges into elegant status indicators, and embedded account color pastilles directly in front of each account balance row.
- **Unified Review Cockpit — CSV Import merged into Bank Sync Review 📄↔📥**:
  - CSV/XLSX file import now opens the same advanced review cockpit used for bank sync, gaining all features: checkboxes, link 🔗 / unlink ⛓️‍💥 buttons, category autocomplete with AI batch, Smart Label suggestions, and status filter bar.
  - Dynamic title and subtitle adapt to context: "Import de Relevé Bancaire" vs "Revue des opérations synchronisées".
  - CSV-specific bar with account selector, file balance badge, and import alerts (old file, gaps, duplicates) shown only in import mode.
  - Commit routing is transparent: import mode calls `save_batch`, sync mode calls bank sync commit endpoint.
  - Background AI analysis for CSV still supported with dismiss/re-open workflow.
- **Purge Sync Queue Button 🗑️**:
  - Added a "Vider le sas" button in the pending sync bar to clear all cached previews, pending ghost operations, and match overrides in a single click (with confirmation prompt).
  - New backend endpoint `POST /api/bank-sync/purge-pending` clears the server-side sync queue. Frontend also clears all `sessionStorage` cache keys.
- **Interactive Unlink & Re-Link in Bank Sync Review ⛓️‍💥🔗**:
  - Added an "Unlink" (`⛓️‍💥`) action button on automatically matched transactions (`⚡ To Reconcile`) inside the Bank Sync Review modal to unbind false-positive matches (e.g. unrelated transactions sharing the same amount and date window).
  - Added a "Link" (`🔗`) action button on unmatched online operations (`🆕 New Operation` and `⏳ Coming / Pending`) to manually bind them to existing database entries via the interactive search and conflict resolution modal.
  - Implemented persistent dual-override architecture (`rejected_matches` and `force_matches`) stored in `sessionStorage` and transmitted to the real-time `/re-evaluate-preview` backend engine, ensuring manual unlink and re-link decisions persist across browser reloads (F5), page navigations, and live database recalculations until committed.
  - Added per-row inclusion checkboxes and a master select-all header checkbox in the review modal, allowing users to uncheck specific operations to skip them during sync commit.
  - Preserved uncommitted/unchecked operations in the pending sync queue and preview cache upon partial commit, allowing remaining suggestions to stay visible in the ghost box.
  - Added assisted description input with autocompletion dropdown (`<datalist>`) and instant category auto-fill from transaction history directly within the review modal inline inputs.
  - Increased desktop review modal maximum width to 1550px for comfortable multi-column transaction inspection, smart label details, and inline edits on wide displays.
- **Manual Ghost-to-Database Transaction Linking 🔗**:
  - Added a fast manual linking mechanism for online ghost transactions that failed automatic matching due to user-entered amount discrepancies, distant dates, or ambiguous matches.
  - Interactive search modal with live search by description, category, or amount, with an optional filter for unreconciled operations.
  - Ordered search results in chronological ascending order (earliest/closest dates first) so operations from the active period appear right at the top instead of distant future recurrence projections.
  - Smart field conflict resolution: allows one-click source toggling between OmniBank (DB) and Online bank values for Description, Amount, and Category (defaulting to DB description, online amount, and DB category), with full inline editability before confirmation.
  - Instantly updates and reconciles the target database transaction and clears the ghost suggestion from the pending sync queue.
- **Collapsible Bank Sync & Ghost Operations Box 👻**:
  - Made the ghost box dynamically collapsible across Dashboard and Timeline views: automatically expands when suggested new operations are present, collapses into a sleek summary header when only account balance discrepancies exist, and hides completely when everything is in sync.
  - Interactive toggle displays account balance breakdowns, delta adjustments, pending matches count, and quick action buttons (`Rapprocher`, `Valider`, `Ouvrir la revue`).
- **1-Click Quick Balance Gap Adjustment ⚡**:
  - Added an interactive 1-click modal on balance discrepancy badges (`⚠️ Difference : +X.XX € ⚡ Adjust`) allowing users to easily bridge unexplained balance gaps.
  - Supports two clean adjustment workflows: **Option A (Initial Balance)** to update starting balance without polluting history/charts, and **Option B (Interest / Regularization Entry)** to create a categorized reconciled transaction (ideal for savings account annual interest).
- **Performance & Data Pipeline Optimization ⚡**:
  - **Environment-Aware SQLite Journal Mode**: Restored high-concurrency `WAL` mode for packaged desktop builds while safely keeping `DELETE` mode for Docker/shared mounts, eliminating exclusive lock contention.
  - **Database Index Acceleration**: Added composite indexes on `transactions` (`date_operation`, `reconciliation_date, date_operation`, and `from_account_id, to_account_id, date_operation`) drastically speeding up transaction lookups and filtering.
  - **Fast Reconciliation Matching**: Replaced non-indexable SQL `julianday` dynamic ordering with range-indexed queries and in-memory proximity sorting, eliminating query bottlenecks during bank synchronization.
  - **Dashboard Balance Calculation Deduplication**: Reused precomputed reconciled balances across all dashboard sub-calculators (`net_worth`, `liquid_net_worth`, `rest_to_live`, and `overdraft_warning`), eliminating 4x redundant full transaction scans.
  - **Frontend Request Deduplication & Query Param Integrity**: Streamlined Overview banner pending sync loading and updated API inflight cache keys to properly separate distinct query parameters.
  - **Real-Time Bank Sync Animation Persistence**: Synchronized the "Relever en ligne" button pulsing and progress animation across all views, page navigations, scheduled background tasks, and browser reloads (F5) via backend status polling.

### Fixed
- **Desktop Bundle Woob Capabilities & Submodules Packaging**: Bundled all dynamic Woob capability modules (`woob.capabilities.bank`, `woob.browser.*`, `woob.tools.*`, `pycountry`, `html2text`, `yaml`, `unidecode`, `lxml`) into the PyInstaller desktop distribution, fixing `No module named 'woob.capabilities.bank'` when synchronizing bank accounts (e.g. Crédit Agricole `cragr`).
- **Background Scheduler Re-Matching DLL Contention Fix**: Removed redundant `pandas` runtime import inside `check_reconciliation`, eliminating `[WinError 206]` during recurring background transaction matching.
- **Bank Sync Vault Unlock via Notification Click**: Clicking a bank sync error notification caused by a locked vault or master password error now directly opens the master password unlock modal (`#masterPasswordModal`), allowing immediate in-place unlocking instead of attempting to open the pending transactions review modal.
- **Upcoming Ghost Operations Reconciliation Date**: Prevented automatic pre-filling of the reconciliation date when editing/adding an upcoming online transaction (`is_coming`), ensuring it remains unreconciled until posted by the bank.
- **Two-Pass Reconciliation Matching**: Resolved transaction matching collision between multiple operations with identical amounts and close dates by matching confirmed bank operations first, preventing pending authorizations from stealing reconciled history records.
- **Instant Ghost Reappearance on Database Deletion**: Fixed an `UnboundLocalError` in transfer mirror detection ensuring deleted database transactions immediately revert to ghost suggestions in the dashboard table.


## [1.0.88] - 2026-08-23

### Added & Improved
- **Upcoming Transactions Detection (Woob `iter_coming`) ⏳**:
  - Automatically fetches unposted/pending bank operations (immediate debit card authorizations, upcoming direct debits) from online banking.
  - Seamlessly integrates with the ghost operations pipeline with a distinctive `⏳ Upcoming` (`À venir`) badge.
  - Commits upcoming operations as unreconciled entries (`reconciliation_date: null`) that will automatically match once posted by the bank.
- **Bank State Discrepancy & Pending Online Indicators ⏳**:
  - Automatically identifies operations reconciled locally in OmniBank that are still listed as pending/upcoming authorizations (`iter_coming`) by the online bank.
  - Added dedicated `⏳ Pending online` (`En attente en ligne`) filter tab with live counts inside the Bank Sync Review modal.
  - Enhanced row styling with distinct warm amber background and border highlights for all pending online operations.
  - Added automatic balance delta explanation badge explaining when an account balance discrepancy is 100% accounted for by pending online authorizations.
- **Orphan Internal Transfer Auto-Linking 🔗**:
  - Automatically identifies isolated single-leg transactions on other accounts matching an incoming or outgoing transfer amount (±0.01 €) and date (±5 days).
  - Seamlessly links and updates existing transactions into internal transfers (`from_account` ➔ `to_account`, `type: transfer`) upon synchronization or review commit, completely eliminating transfer duplicates when adding or syncing multiple bank accounts.
  - Surfaces a clear `🔗 Transfer link` (`Liaison virement`) badge and explanatory tooltip in the review modal and ghost box.
- **Bank Balance Consistency Indicator & Delta Validation Guide ⚖️**:
  - Automatically fetches live remote bank balances (`acc.balance`) from Woob and compares against OmniBank's local reconciled balance (`calculate_balances(only_reconciled=True)`).
  - Smart 3-state balance indicators: 🟢 `In Sync` (exact match), 🔵 `In Sync after Commit` (difference solved by pending ghosts), and ⚠️ `Difference` with precise delta amount.
  - **Delta-Guided Validation 🎯**: Automatically identifies and visually highlights ghost transactions whose amount exactly matches the balance difference with a `🎯 Resolves difference` (`Résout l'écart`) badge.
- **Unified Reconciliation States Across All Views 🎨**:
  - Centralized reconciliation logic into `ReconciliationStates` and `ReconciliationActions` modules, eliminating duplicated implementations across 5 views (Timeline, All Operations, Overview, Recurrence Details, Recurrence Timeline).
  - Overview "Opérations à rapprocher" table now properly distinguishes unposted upcoming authorizations (displaying purple `⏳ À venir` button) from posted bank transactions (displaying emerald `⚡ Trouvé en banque`).
- **Confirmed-Only Batch Reconciliation 🛡️**:
  - Batch bank reconciliation ("Rapprocher les opérations confirmées") now strictly targets confirmed/settled bank operations, safely ignoring pending/unposted authorizations (`is_coming`).
  - The sync banner dynamically separates confirmed matches from upcoming online operations, displaying `X prête(s) à rapprocher • Y en attente en ligne` and only surfacing the batch action button when confirmed transactions are available.
- **Bank Sync Modular Refactoring 🏗️**:
  - Extracted the monolithic `bank_sync.js` (3100+ lines) into 5 focused sub-modules: `bank_sync_vault.js`, `bank_sync_pending.js`, `bank_sync_review.js`, `bank_sync_sync.js`, `bank_sync_connections.js`.
  - Full backward compatibility preserved via `Object.assign(window.BankSyncView, {...})` pattern.
- **SQLite Journal Mode Compatibility 💾**:
  - Unified journal mode to `DELETE` across all environments (local + Docker) to eliminate `.db-wal`/`.db-shm` lock conflicts on Docker Windows volume mounts.

### Fixed
- **Reconciliation error toast restored**: Centralized `ReconciliationActions.toggle()` now properly displays an error toast on API failure, restoring the feedback that was lost during the refactoring.
- **Error message display in Timeline/All Operations**: Added user-visible error fallback when data loading fails, replacing a silent empty table.


## [1.0.87] - 2026-08-20

### Improved & Fixed
- **Comprehensive Bilingual Internationalization (FR / EN) 🌐**:
  - Fully translated bank synchronization header badges (encrypted status, vault countdown with dynamic day units, auto-sync widget).
  - Localized bank connection error fallbacks, error reporting action buttons (`Copy`, `Issue`, `Diag`), and account mapping modal.
  - Eliminated all remaining hardcoded UI strings, placeholders, and tooltips across diagnostics, smart rules, settings, recurrences, and budgets.
  - Synchronized over 110 new translation keys with strict parity in `fr.json` and `en.json` (UTF-8-SIG).
- **AI Assistant Tool Badges & Descriptive Tooltips 🤖**:
  - Replaced technical function names on AI tool usage badges with user-friendly translated labels.
  - Added descriptive hover tooltips explaining the exact action taken by the AI assistant for each tool.
  - Updated tool emoji mapping across all 32 read and write assistant actions.
- **Security Hardening 🔒**:
  - Added strict Content Security Policy (CSP) for the Tauri WebView with CDN whitelist.
  - Fixed path traversal vulnerability in file upload endpoints with `_safe_filename()` sanitization.
  - Removed unnecessary shell execution capabilities from Tauri desktop permissions.
  - Moved sensitive credentials from URL query parameters to request body in bank sync API.
  - Restricted CORS to localhost/Tauri origins only.
  - Added XSS protection with `escapeHtml()` for user-generated content display.
  - Pinned all Python dependency versions in `requirements.txt`.
  - Removed dead code containing legacy license secrets.
- **Docker Password Protection 🐳**:
  - Optional HTTP Basic Auth for Docker deployments via `OMNIBANK_PASSWORD` environment variable.
  - Zero-config default: no password required for backward compatibility.
  - Unraid template updated with the new optional password field.
- **Build Optimization ⚡**:
  - Reduced installer size from 87 MB to 53 MB (-39%) by excluding unused binary dependencies (scipy OpenBLAS, Pillow AVIF/FreeType codecs).
  - Fixed PyInstaller spec to properly bundle static files via `datas` entries.
  - Fixed sidecar directory structure for correct auto-update migration.
- **Bug Fix — Bank Sync UI 🐛**:
  - Fixed a pre-existing syntax error in `bank_sync.js` (unclosed `if` block) that silently broke the bank synchronization section rendering.



## [1.0.86] - 2026-08-19

### Added & Improved
- **Code Audit & Backend Hardening 🛡️**:
  - Scoped pending bank synchronization cache management (`_PENDING_SYNC_DATA`) strictly per profile ID to eliminate race conditions.
  - Converted maintenance queries in `maintenance.py` to parameterized SQLAlchemy ORM queries.
  - Eliminated bare `except:` clauses across `finance_engine.py`, `csv_parser.py`, `csv_manager.py`, `ai_helpers.py`, and `chat.py`.
  - Enforced single-responsibility and caller-controlled database transaction atomicity in `CredentialVault`.
  - Added Linux environment marker for `uvloop` dependency in `requirements.txt`.
- **Bank Synchronization Error Handling & Diagnostics 🩺**:
  - Enhanced Woob error translation (`clean_error_message`) with explicit detection of `FormNotFound`, `BrowserUnavailable`, `AppValidation`, and `ActionNeeded`.
  - Full traceback logging for synchronization exceptions.
  - Persistent error reporting and action buttons (`📋 Copier`, `🐙 Issue`, `⚙️ Diag`) on connection cards surviving page reloads (F5).
- **Diagnostics Navigation & Visual Highlighting 🎯**:
  - Added `window.app.navigateToDiagnostics()` helper for all Diag triggers across the app.
  - Smooth auto-scroll with glowing pulse highlight animation (`sectionHighlightPulse`) directly centering on the Diagnostics & Incident Report section in Settings.
- **UI Animation Direction Polish 🔄**:
  - Added counter-clockwise spinning animation (`spin-reverse`) matching the natural arrow direction of badge sync icons.

## [1.0.85] - 2026-08-18

### Added & Improved
- **Bank Synchronization & 2FA Account Discovery 🏦**:
  - Interactive 2FA / SCA authentication stream during account association modal (supporting BoursoBank mobile validation and SMS OTP).
  - Strict cryptographic and profile isolation for remote accounts cache (`omnibank_remote_accounts_{profile}_{backend}_{id}`) preventing cross-institution cache display.
  - Automatic cache purge on connection deletion or new connection creation, enforcing live account fetching from the bank.
  - Restored full dropdown selection for all 39 Crédit Agricole regional branches.
  - Integrated 1-click diagnostic buttons in error banners (Configuration & Diagnostics, Copy Bug Report, Create GitHub Issue, Retry).
  - Fixed background auto-sync scheduler loop on unmapped bank connections.
- **Smart Labels & Original Bank Descriptions 🏷️**:
  - Retained and displayed original raw bank descriptions with bank badge (`🏛️ <raw_description> 💡`) under editable description fields in review modals.
  - Proactive smart label batch resolution during synchronization review.
- **Account Balance Realignment & Retro-Adjustment ⚖️**:
  - Added intelligent **Balance Realignment** assistant in the account edit modal to automatically compute starting balance from current actual bank balance.
  - Automatic retro-calculation of initial balance on first batch import of newly connected bank accounts to prevent double-counting historical transactions.
- **Secure Vault Management 🔐**:
  - Added secure vault reset endpoint and interactive reset link on the master password modal with clear confirmation dialogs.
- **Dynamic Multilingual Notifications & UI Polish 🌐**:
  - Dynamic on-the-fly bilingual translation (FR/EN) for bank sync, success, up-to-date, and error notifications matching the user's active language.
  - Fixed listbox scrollbars (`overflow-y: auto`) and visibility of 4+ accounts in transaction forms.
  - Instant live removal of validated ghost operations without requiring a manual page refresh.

## [1.0.84] - 2026-08-18

### Added & Improved
- **Smart Label Engine & Auto-Categorization 🏷️**:
  - Automatically translates cryptic bank labels (e.g. `CB CARREFOUR 74210`, `PRLV SEPA SPB`) into clean merchant names (`Carrefour`, `Assurance Téléphone`) and auto-assigns matching categories based on your spending history.
  - Automatically learns new merchant names and habits as you validate or edit transactions.
  - New **Règles de correspondances** hub in Settings to view, search, add, edit, or delete label rules.
  - 1-click inline status toggle between **Mapped** (`🏷️`) and **Ignored** (`🚫`) without losing original custom names and categories.
  - Optimized table layout and column widths preventing truncated header labels.
- **UI & Dark Mode Improvements 🎨**:
  - Fixed chart gridlines visibility in light theme on Simulator and Trends charts with clear 0 € baseline highlighting.
  - Harmonized badge height and alignment in Bank Sync header.
  - Modern dark scrollbars and native `color-scheme: dark` integration for modal dialogs and scrollable panels.
- **Visual Online Ghost Rows 👻**:
  - Newly detected online bank transactions appear immediately as interactive ghost cards above Dashboard, Operations, and Overview views.
  - 1-click inline actions to validate, edit, or dismiss unrecorded transactions directly.
  - Bulk validation button (*Valider les nouvelles opérations*) to record all pending transactions in one go.
- **Universal Bank Synchronization (Woob) 🏦**:
  - Direct local sync with 96+ French banking institutions with 100% offline security (zero cloud, zero data tracking).
  - Background auto-sync scheduler with in-app notification summaries and interactive mobile/SMS 2FA validation support.
  - Automatic detection of internal mirror transfers between your accounts to avoid duplicates.
- **Multi-Profile Vault Isolation 🔐**:
  - Strict cryptographic and session isolation: each profile now manages its own encrypted vault and master password with zero cross-profile leakage.
- **1-Click Anonymized Diagnostics & Bug Reporter 🩺**:
  - New diagnostic hub in Settings collecting anonymized logs and error traces with 1-click export to GitHub Issues.
- **Accounts Table Dual Balances & Live Subtotals 💳**:
  - Clear side-by-side display of initial balance and live current balance for every account.
  - Real-time cumulative balance subtotals per category (*Disponibilités actuelles*, *Épargne totale*, *Capital restant dû*).
- **Notification Center Improvements 🔔**:
  - Added a 1-click **Tout supprimer** button in the notification popover with double-click confirmation.

## [1.0.83] - 2026-08-15

### Added & Improved
- **Financial Project & What-If Scenario Simulator 🔮 (Feature 1.C)**:
  - **100% Secure Sandbox**: Simulate major financial projects (vehicle purchase, home renovations, mortgage loan, sabbatical leave, cost-of-living adjustments) over customizable horizons (6 to 36 months) without altering or polluting real database transactions.
  - **Real-Time Prudence & Realism Slider (Curseur de Prudence) 🛡️**: Seamless interactive slider allowing you to blend your real historical past cash flows (`🎯 100% Réel`) with conservative stress-test assumptions (`🛡️ Stress-test`) at 60 FPS with instant curve morphing.
  - **Direct Clickable Shortcuts & Reset Badges**: Click directly on the extremity labels (`🎯 100% Réel`, `🛡️ Stress-test`, `-100%`, `+20%`) or value badges (`⚖️ 50% Mix`, `0% Normal`) to snap sliders instantly without navigating menus.
  - **Budget Effort Slider & Monthly Impact ⚡**: Dynamically adjust your variable spending from $-100\%$ to $+20\%$ with real-time feedback displaying the exact monthly saving in €/month.
  - **Smart Break-Even Advisor ("Conseiller d'Équilibre") 💡**: Automatically calculates the exact effort needed to prevent an overdraft during major projects, offering a one-click button to apply the optimal variable expense reduction.
  - **Dual-Curve Interactive Projection**: Visualise your simulated financial trajectory with Chart.js compared against your baseline trajectory, including zero-threshold overdraft markers and lowest cash points.
  - **Instant Scenario Builder & Live Toggles**: Add, edit, or duplicate custom simulated events (one-off expenses, lump-sum incomes, monthly recurring loans, relative percentage variations) with instant toggle switches for real-time recalculations.
  - **Configurable Reference Income Options**: Choose how your regular income is projected in the baseline trajectory — Auto-estimated 12-month average, Historical N-1 month-by-month seasonality (including 13th month & bonuses), Custom fixed amount (€/month), or Disabled (declared recurrences only).
  - **Ready-to-Use Presets**: Quick templates with pre-configured parameters for Auto Loans, Home Renovations, Sabbatical Leaves, and Real Estate projects.
  - **Polished Mobile & Desktop Ergonomics 📱**: Refined mobile viewport with comfortable 14px horizontal margins (preventing text edge-clipping), widened comfortable sliders, and responsive 4-card KPI grid.
  - **Full Multilingual & Localized Presets**: Complete bilingual (FR/EN) support across all simulator components — including dynamic month labels on curves and tables, localized horizon selectors, overdraft badges, and preset templates that generate scenario descriptions and event labels in the user's active language.
  - **Optional Feature Toggle in Settings**: Easily enable or disable the Simulator module from the *Fonctionnalités Optionnelles* section in Settings to customize your navigation bar.
  - **Comprehensive Monthly Breakdown**: Detailed month-by-month table highlighting starting balances, baseline cash flows, simulated impacts, final balances, and critical overdraft alerts.




- **Enhanced AI Assistant Experience & Flawless Formatting 💬**:
  - **Clean & Readable Responses**: The AI assistant now automatically cleans and formats all responses into elegant Markdown, preventing any raw data blocks or technical JSON payloads from cluttering your chat stream.
  - **Polished Financial Insights**: The *"Approfondir avec l'IA"* feature now delivers crystal-clear, structured analytical insights without raw text noise.
  - **Pristine Responsive Chat Interface**: Re-engineered the chat layout to fit your screen seamlessly with zero horizontal overflow, preventing conversation bubbles or sidebars from stretching out of bounds.

- **Direct Quick Actions on Overview Dashboard ⚡**:
  - **Complete Action Suite**: The *Opérations à rapprocher* list on the Overview page now features the full suite of quick actions directly on each row: **✓ Rapprocher** (Instant reconcile), **⏭️ Passer** (Skip occurrence for recurrences), **📋 Dupliquer** (Clone operation), **✏️ Modifier** (Quick edit modal), and **✕ Supprimer** (Delete with confirmation and undo toast).

- **Faster, Ultra-Responsive App Performance ⚡**:

  - **Snappier Page Transitions**: Completely streamlined internal modules across Chat, Settings, and Recurrences for faster loading, silky-smooth modal popups, and improved battery/CPU efficiency.
  - **Smoother Conversation Flow**: Optimized conversation history handling and context compression, ensuring discussions with the AI assistant stay light, snappy, and responsive.

- **Modernized Core & Reliability Boost 🚀**:
  - **Zero-Deprecation Architecture**: Modernized backend API data validation schemas with the latest Pydantic v2 engine (`model_dump()`, `@field_validator`), delivering faster payload parsing and eliminating internal deprecation warnings.
  - **Modernized Application Lifecycle**: Transitioned API startup and background processes to FastAPI's streamlined `lifespan` manager, ensuring rock-solid initializations of background auto-backups, network discovery, and graceful shutdowns.
  - **Rock-Solid Test Suite (100% Green)**: Hardened test isolation across all functional domains (accounts, multi-profile transfers, AI financial reports, smart recurrences, currency conversion, and simulator) with 52/52 tests passing.
  - **Standardized UTC Time Stamps**: Unified all internal transaction and audit timestamps to modern timezone-aware standards for flawless cross-session accuracy.


## [1.0.82] - 2026-08-07

### Fixed & Improved
- **Global Undo/Redo Support for Subscription Closure ↩️**:
  - **Full Reversal Integration**: Integrated `CLOSE` and `REOPEN` recurrence actions into the global Undo/Redo history engine (`history_service.py`).
  - **Automatic Recurrence Regeneration & Cleanup**: Undoing a subscription closure restores `is_closed = False` and automatically regenerates future recurring instances, while redoing a closure cleans up future unreconciled instances.
  - **Conflict Safety**: Added `CLOSE` and `REOPEN` action types to dependency conflict checking (`check_undo_safety`).

## [1.0.81] - 2026-08-07

### Added & Improved
- **Clean Mid-Year Subscription Closure & Reopening 🛑**:
  - **Dedicated Closure Modal**: Easily close active subscriptions mid-year with flexible cutoff dates (*Today*, *End of current month*, or *Custom date*). Future unreconciled instances after the cutoff date are cleanly purged, while past accounting records and reconciled transactions remain intact.
  - **In-Line Confirmation**: Reopening closed subscriptions now requires explicit in-line modal confirmation (`showInlineConfirm`), preventing accidental resume of recurring instances.

- **Unified Recurrence Action Menu Layout 🎨**:
  - **Streamlined Action Placement**: Action buttons (`✏️`, `🛑`/`🔓`, `🗑️`) are now cleanly unified in the top-right header of the expanded details drawer (*"Détails des opérations de l'année"*), eliminating duplicate buttons from main table rows.
  - **Pristine Timeline View**: Kept the Chronogramme (Gantt) 12-month visual grid clean, uncluttered, and perfectly aligned with zero layout distortion.

- **Data Sovereignty & Privacy Safeguards 🛡️**:
  - **Untracked Sensitive Profile Data**: Removed `data/profiles.json` and runtime profile directories from Git tracking (`git rm --cached`).
  - **Repository Protection**: Added strict `.gitignore` patterns and provided an anonymized template file (`data/profiles.json.example`).


## [1.0.80] - 2026-08-07

### Added & Improved
- **Ultra-Responsive Interface & Speed Boost ⚡**:
  - **Instant Visual Feedback**: Enjoy immediate responsiveness when creating, editing, deleting, or reconciling transactions. Modals close and lists update instantly without frustrating page lag.
  - **Seamless Background Refresh**: Financial calculations and updates now process in the background without freezing or interrupting your workflow.

- **Refined Overview & Display Ergonomics 🎨**:
  - **Sleek Summary Cards**: Realigned key indicator cards ("Solde", "Reste à vivre", "Projection", "Risque découvert") to display large monetary amounts cleanly without text wrapping, line overlaps, or squishing.
  - **Harmonized Table Headers**: Restored complete, translated table headers (`Compte`, `Montant`, `Actions`) across all overview lists.

- **Seamless Profile & PIN Security 🔒**:
  - **Reliable Security Setup**: Fixed an issue where clicking "Configurer un PIN" or "Modifier PIN" inside profile settings failed to open. Setting up or updating security PINs now opens smoothly every time.

- **Analytics View Internal Transfer Visibility 🔁**:
  - **Unfiltered Internal Transfer Tables**: Internal transfers (`type == 'transfer'`) now remain visible in their dedicated summary tables on the Analytics ("Synthèse") page even when viewing "All Accounts", allowing users to track annual transfer volumes while keeping global Net Income calculations (`Income - Expenses`) completely neutral.

- **Dynamic Budget Envelopes UI Refresh ⚡**:
  - **Instant UI Updates**: Fixed an issue where validating AI budget proposals or executing bulk budget cleanup required a manual page refresh (F5) to update the UI. Budgets now re-render dynamically across all cards immediately upon confirmation.


### Added & Improved
- **Comprehensive Multi-Profile Backup Protection 🛡️**:
  - **Full All-Profiles Auto-Backups**: Automatic background backups now protect all your master profiles in a single archive (instead of backing up only the currently active profile), ensuring no profile data is ever missed.
  - **Clear Archive Naming**: Automatic backup files are now explicitly named `auto_backup_all_profiles_YYYYMMDD_HHMMSS.zip` so you can immediately recognize complete multi-profile archives.

- **Smart Restore Safeguards & Security 🔒**:
  - **Accidental Mis-Restore Prevention**: OmniBank now intelligently detects archive types during restoration. Attempting to restore a single-profile backup globally (or a global backup into a single profile) is blocked with clear, user-friendly instructions, protecting your financial records from accidental corruption.
  - **Archive Security Validation**: Integrated path-traversal safeguards during zip extraction to guarantee safe restoration from external archives.

- **Windows & Docker Path Resolution 📂**:
  - **Exact Local Explorer Path**: The "Copy path" button for backup storage locations now copies the real Windows host folder path (e.g. `D:\...\data\backups`) instead of container-internal paths (`/app/data/backups`), allowing you to paste it directly into Windows File Explorer.

- **UI & Multi-Language Polish ✨**:
  - **Custom Confirmation Modals**: Replaced system alert popups with native OmniBank dark-mode confirmation dialogs for global restores.
  - **Full i18n Translation**: Added complete English and French translations for all backup, restore, and error notifications.

## [1.0.78] - 2026-08-05

### Added & Improved
- **New Overview View ("Vue d'ensemble") 👀**:
  - **All-in-One Financial Dashboard**: Introduced a modern, streamlined full-screen overview designed to give you an instant 360° summary of your personal finances.
  - **Hero Financial KPIs**: Display total net worth, spendable *Reste à Vivre* (left-to-live), upcoming salary date, and proactive overdraft warnings at the top of your dashboard.
  - **Central Pending Operations Table**: Easily review, filter, search, and reconcile all pending operations from a single central table without switching screens.
  - **6-Month Financial Trend**: Interactive visual chart tracking your balance and spending trends over the past 6 months.
  - **Budgets & Savings Snapshot**: At-a-glance status indicators for your active budget envelopes and savings progress, with direct quick-links to detailed views.

- **Financial Trends Accuracy & Multi-Mode Visualizations 📊**:
  - **Directional Internal Transfer Accounting**: Overhauled `/api/stats/categories_by_month` calculation logic to handle internal transfers and recurring savings deposits accurately (+ / - signed directionally for individual accounts; net zero for "All accounts").
  - **Savings Account Accuracy**: Savings deposits (e.g. transfers to Livret A) now properly reflect as incoming deposits rather than false fixed expenses.
  - **4 Interactive Chart Modes**: Switch seamlessly between **Sorties / Expenses**, **Recettes vs Sorties / Income vs Expenses**, **Bilan mensuel / Monthly Cash Flow**, and **Solde historique / Balance History**.
  - **Seamless View Propagation**: Clicking "Voir tout →" from the Overview smoothly transitions to the full Trends view while carrying over your active account filter and chart mode.
  - **Smooth Pan & Pinch-Zoom**: Added smooth animated pan/drag controls (`Chart.js` + `Hammer.js`) for natural chart navigation on desktop and mobile touchscreens.

- **UX, Mobile i18n & Interface Polish 📱✨**:
  - **Dynamic Mobile Language Selector**: Added a dynamic language dropdown selector in the mobile burger menu that detects available `.json` translation files automatically.
  - **Closed Accounts Filter**: Automatically hides closed accounts (`is_closed == true`) from account selection dropdowns across the Overview and Trends views.
  - **Clear Financial Wording**: Renamed ambiguous "Solde net" to **"Bilan mensuel"** (*Monthly cash flow*) across buttons, tooltips, legends, and stat cards to prevent confusion with bank account balances.
  - **Visual Alert Indicators for Past Unreconciled Transactions ⏳**: Added subtle amber alert indicators for past unreconciled operations across Overview, Timeline, and Operations History.
  - **UI Icon Cleanup**: Removed duplicate button icons on primary action buttons for a clean, professional aesthetic.

## [1.0.77] - 2026-08-03

### Added & Improved
- **Smarter AI Health Reports & Financial Forecasts 🤖📈**:
  - **Exceptional Expense Detection**: Major one-time purchases (like buying a car or major appliance) are now automatically detected and excluded from daily spend projections, preventing false overdraft warnings after large planned expenses.
  - **Real-World Pending Expense Tracking**: Pending transactions and scheduled bills are now factored into your 30-day forecast to ensure short-term balance projections match your actual budget.
  - **Reste à Vivre & Savings Cushion**: Proactive AI reports now prioritize your *Reste à Vivre* (left to live) indicator while recognizing piggy bank savings as an emergency safety net before any real bank overdraft occurs.
  - **Clean Report Formatting & AI Chat Awareness**: Cleaned up AI report rendering in notifications and improved AI chat responses to contextualize large purchases intelligently without panicky budget advice.

- **Inter-Profile Transfers & Approval Workflow ↔**:
  - **Direct Transfers Between Profiles**: Effortlessly transfer money between accounts belonging to different profiles (e.g., partners, family members, or shared activities).
  - **Approval Queue**: Incoming transfers wait for your explicit confirmation (*Accept* or *Decline*) before impacting your balance or transaction history, keeping full control in your hands.
  - **Notification Center Integration**: Manage pending transfers directly from the notification bell (🔔) with instant one-click actions or open a dedicated details view.
  - **Seamless Dashboard Updates**: Accepting a transfer instantly adds the operation to your dashboard, auto-scrolls to the new row, and highlights it with a clear green animation without needing a page refresh.

- **Smart Multi-Currency Conversions 💱**:
  - **Automatic Currency Conversion**: Sending money between profiles with different currencies (e.g., USD ➡️ EUR) automatically converts the amount to the recipient's currency using standard exchange rates.
  - **Original Currency Badges**: View both the converted amount and original sent amount (e.g., `🌐 $50.00 USD`) across notifications, pending details, and transaction tables for total transparency.

- **Mobile Viewport Actions Card View 📱**:
  - **Responsive Action Cards**: Transformed the truncated 6-column data table into responsive single-card components (`.mobile-card-table`) on mobile viewports ($\le 768\text{px}$).
  - **Unclipped Details & Touch Controls**: Expanded full action details and formatted dates with clean multi-line layouts and touch-friendly 36px action buttons (`🔍 Details` & `↩ Undo`).

## [1.0.76] - 2026-08-03

### Added & Improved
- **100% Mobile Viewport Compatibility 📱**:
  - **Single-Line Compact Header**: Streamlined top header bar into a single-row 52px layout on mobile ($\le 768\text{px}$) with hamburger menu ☰, centered logo 🏦, and profile badge + notification bell 🔔.
  - **Opaque Sticky Filter Bars**: Enhanced filter headers across History and Timeline views with solid background surfaces and drop shadows (`box-shadow`), eliminating card bleed during page scrolling.
  - **Fixed History Totals Footer**: Repositioned operations summary metrics (`OPÉRATIONS`, `DÉPENSES`, `RECETTES`, `TOTAL AFFICHIÉ`) into a fixed bottom bar anchored to the viewport in a compact 2×2 grid layout.
  - **Recurrences Mobile Card View**: Transformed the 11-column data table into responsive single-row card components (`.mobile-card-table`) with custom `data-label` cell formatting and an overflow-free scroll container (`.table-responsive`).
  - **Full-Width & Compact Recurrence Details**: Expanded unfolded template occurrence cards (`.rec-details-cell`) across 100% of mobile card width with a 320px scrollable container (`.rec-instances-list`).
  - **Reactive Detail Toggle (`toggleRow`)**: Fixed CSS specificity issue allowing expanded recurrence detail cards to toggle reactively on subsequent clicks.
- **Transaction Edit Modal Polish & Ergonomics 🛠️**:
  - **Fixed Footer Overflow**: Resolved primary save button truncation when *Keep Open*, *Clear Fields*, and *Delete Transaction* options are active.
  - **Action Label & Layout Optimization**: Shortened primary action button text to **"Enregistrer"** (`Save` in EN), expanded modal container width to `660px` max, and added responsive `flex-wrap` layout to fit all screen sizes smoothly.

## [1.0.75] - 2026-08-01

### Added & Improved
- **Multi-Master Profiles 👥**: Create and seamlessly switch between multiple completely isolated financial workspaces (Personal, Business, Association) on a single installation with 100% offline data sovereignty.
- **Custom Accent Colors & Live Preview 🎨**: Personalize each profile with custom theme accent colors, featuring real-time live preview without darkening the background interface.
- **Rich Profile Customization & Emoji Picker ⚙️**: Choose custom icons/emojis with an integrated emoji selector, configure main currency, default pay cycle day, date format, and export individual profile backups.
- **Instant Dynamic Updates ⚡**: Profile settings (pay day, currency, date formatting) apply immediately across the entire dashboard without requiring page reloads (F5).
- **Automatic Backup Settings Sync 🔄**: Restoring a database backup automatically synchronizes profile settings with your restored financial data.
- **Enhanced Security & Auto-Lock 🔒**: Protect individual profiles with an optional PIN code, auto-lock inactive sessions, and validate inputs using the `Enter` key.
- **Full Bilingual Support (EN / FR) 🌐**: Complete English and French localization across all profile configuration panels and cards.
- **Profile-Scoped & Global Backups 📦**: Export or restore individual master profiles or full application multi-profile backups in one click.

## [1.0.74] - 2026-07-30

### Added & Improved
- **Trends View Toolbar & Database Persistence 📈**:
  - Relocated **Alignment** dropdown ("Rolling" / "Calendar year") inline next to the "Superimpose years" switch in the header bar, keeping it permanently active across single-curve and superimposed modes.
  - Saved user view settings (`trends_superimpose`, `trends_alignment_type`, `trends_timeframe_months`, `trends_account_id`) directly in SQLite database via `/api/config` for instant cross-browser preference synchronization.
- **Budgets & Envelopes Refactoring 💼**:
  - Thread-safe AI status management in `budget_ai_service.py` via `threading.Lock` and non-blocking asynchronous calls to Ollama.
  - Unique DB index constraint on `Budget(name, envelope_type)` and check constraint `chk_budget_envelope_type`.
  - Automatic cleanup of orphan account IDs in `Budget.account_ids` when deleting an account (`accounts.py`).
  - Fragile closure pattern fix in `budget_service.py` (`_match_account` using default argument scope capture).
  - Externalization of inline styles from `budgets_render.js` to semantic CSS classes (`.bv-*`) in `style.css` (~120+ inline styles migrated).

## [1.0.73] - 2026-07-27

### Added
- **Transaction Form – Improved "Keep Open" mode 📋**:
  - New **"Clear fields"** badge-button (visible only when "Keep Open" is active): automatically clears the description, amount, category, check slip, attachments and budget fields after each save. State is persisted in `localStorage` independently from the "Keep Open" toggle.
  - "Keep Open" mode now also works in **edit mode**: the modal stays open after updating an existing transaction.
  - The **"Remove last entry"** button now appears below the toggles (second row) and is only shown after the first save in create mode.
  - In **edit mode**, that same button becomes **"🗑️ Delete transaction"** with an inline 2-click confirmation (first click → red alert state + auto-reset after 3 s, second click → delete + close modal).
- **Global button text centering 🎨**: added `display:inline-flex; align-items:center; justify-content:center` to the `.btn` class for perfect centering in all contexts (fixed height, asymmetric padding, etc.).

### Fixed & Improved
- **Accent-insensitive search 🔍**:
  - Search fields now ignore accents across the entire application (e.g. typing `peage` finds `Péage`).
  - Affected files: transaction add/edit form (`form.js`), category manager view (`categories_manager.js`), and multi-select component (`multi-select.js`).
  - Consistent use of `cleanStringForSearch()` (NFD normalisation + diacritic removal), already in place in the recurrence manager.
- **Transaction form footer**: refactored layout into a single row (compact toggles on the left, action buttons on the right with `white-space:nowrap`) — the "Save transaction" button is no longer clipped.
- **"Clear fields" state preserved**: toggling "Keep Open" from Off → On now restores the previous state of the "Clear fields" badge instead of resetting it.

## [1.0.72] - 2026-07-26

### Added
- **Analytics & PDF Export - Inactive Categories & Types 📊**:
  - Added "Show/Hide inactive categories" toggle per transaction type in the Synthèse view.
  - Added option to include inactive categories and completely inactive transaction types in PDF exports with full annual historical totals.
  - Exposed `inactive_types` data endpoint in backend stats API.

### Fixed & Improved
- **Analytics Summary Table Accuracy 🧮**:
  - Fixed annual column total sums so historical totals include all active/inactive categories across all years instead of truncating based on the filtered period.
- **PDF Export Rendering 📄**:
  - Removed container `max-height` and `overflow` CSS bounds in print mode to prevent table clipping.
  - Corrected `no-print` DOM filtering scope to preserve inactive rows and inactive type tables when requested.
  - Improved layout spacing between type tables in printed reports.

## [1.0.71] - 2026-07-25

### Added
- **Multi-Currency Support 💱**:
  - Real-time currency conversions, customizable exchange rates, multi-currency transaction/account support, and original currency badges.
- **Advanced PDF Export Module 📄**:
  - Modular section cards, dynamic page breaks, parameter persistence, and custom date range selection in exports.
- **AI Budget Assistant 🧠**:
  - Improved suggestions from the AI assistant
- **Budget Load Speed & Performance Optimizations ⚡**:
  - Added SQLite indexes on `Transaction.budget_id` and composite `(category, date_operation)`.
  - Optimized Python $O(B \times T)$ nested loop with $O(1)$ category lookup dictionary (`txs_by_cat`).
  - API endpoint consolidation via `period_filter=all` single-query status batching and embedded `savings_overflow` inside `/api/budgets/capacity`.
  - Frontend parallelized category loading (`Promise.all`), eliminated `/api/stats/dashboard` dependency from Budgets view, and eliminated double DOM rendering.

### Fixed & Improved
- **AI Budget Wizard & Simulator UX 🧠**:
  - Preserved yearly/monthly period settings during envelope creation.
  - Smoothed historical estimations and enabled instant slider reactivity.
  - Graceful Ollama AI connection error handling, scale displays, and salary badges.
- **UI & i18n 🌐**:
  - Fixed toggle switch alignment and knob centering styling.
  - Improved wording and i18n keys for budget capacity panel.
  - Added missing translation keys for date selectors in exports.

## [1.0.70] - 2026-07-23

### Added
- **Full Budgets Module Refactor 💡**: Refactored and modularized frontend architecture (`budgets_core`, `budgets_render`, `budgets_ai`, `budgets_modals`) and backend (`budget_service.py`) for improved maintainability and faster rendering.
- **Advanced AI Budget Simulator 🧠**:
  - Humanized and explanatory AI status pipeline with automatic Ollama retries and fallback mechanisms.
  - Granular thematic envelope breakdowns and automatic budget capacity calculation.
  - Real spending balance comparison badges and clickable history badges to directly apply suggested amounts.
  - ⚡ Sync button for committed expenses to instantly align budget amounts.
  - Exact cent matching for fixed charges and corrected average calculation for monthly/yearly categories.
- **Action History & Auditability 📜**:
  - Added deep dive details modal for undoable actions with dynamic entity name resolution (accounts, budgets, recurrences).
  - Smart dependency verification and inline confirmation before action reversal.
  - Automatic exclusion of AI facts/memories from global audit history.

### Fixed & Improved
- **AI Assistant & Chat Optimizations 💬**:
  - Optimized local LLM proactive memory and refined backend tool usage.
  - Cleaned up and reorganized unwanted categories suggested by AI.
  - Automatically hidden suggestion panel when no recommendation is needed.
  - Fixed scroll issues during bulk budget envelope deletions.
- **Maintenance & i18n 🌐**:
  - Automated alphabetical sorting and key alignment across i18n files (FR / EN).
  - Removed frugal/austerity wording in favor of a neutral and supportive tone.

## [1.0.69] - 2026-07-19

### Added
- **Accent-Insensitive Search 🔍**: Implemented accent-insensitive and case-insensitive search capability across Dashboard (Timeline), Operations History, Recurrence templates, and Budget envelope categories.

### Fixed
- **Budget Envelope Category Selection bug 💰**: Resolved an issue where filtering categories during budget editing would cause hidden checked categories to be lost on save. Selection is now managed in JS state instead of relying purely on visible DOM elements.

## [1.0.68] - 2026-07-18

### Added
- **Global Activity & Undo System 🕓**: Full write operation tracking (CRUD) across all entities. Header undo/redo arrows, paginated "Actions" panel, and toast notifications for instant reversal.
- **Multi-Account Block Parsing 🏦**: Automatic segment extraction from concatenated multi-account bank exports (e.g. Crédit Agricole single-sheet exports with Livret A, LDD, etc.).
- **Match Confidence Index**: Confidence score (0-100%) with auto-parse above 50% and manual segment selection dropdown below 50%.
- **Import Modal Row Filters 🔍**: "All / To Add / To Reconcile" filter tabs in the import verification modal.
- **Import Validation Alerts 📥**: Duplicate, old file, gap (>3d), obsolescence (>7d), and account-change detection warnings on statement import.
- **AI Budget Summary Tool**: Consolidated `get_budgets_status` tool returning budgeted/spent/reconciled/remaining for AI reasoning.
- **AI Chat Auto-Scroll Lock**: Direction-aware lock with 30px bottom threshold to prevent accidental re-engagement.
- **AI Write Capabilities & Validation Queue (Human-in-the-Loop) 🔐**: 10 CRUD tools for Ollama — all writes are simulated, reviewed via side-by-side comparison modal, and only committed on explicit user validation.
- **i18n Improvements**: Migrated all AI action boxes, modals, and buttons to translation layer; refined French translations.
- **Improved AI Chat Context Compression**: New buffered compression with user feedback indicator ("Compression en cours..."), 90% threshold, and synced LLM summary call. Compressed summary appears as a collapsible bubble in the conversation timeline with inline editing, delete (reverts to raw sliding window), and regenerate (with custom instruction via dedicated modal). Fully non-destructive — all messages preserved in DB. Crash recovery resets stuck compression after 5 min.
- **Chat IA Cancellation Persistence**: Interrupted responses (either via new message stream, context regeneration, or message edits) now correctly display the cancel banner and persist in the database, surviving page refreshes (F5).
- **Stop Button on Message Edits**: The "Stop" button is now visible and fully functional when saving an edited user message.
- **Global Undo/Redo Header Synchronization**: Global Undo/Redo arrows in the header now update immediately upon any backend write operation (such as AI tool executions) or tab switches.
- **Friendly Tool Badges in Chat**: Replaced raw technical tool names on badges with localized friendly descriptions.
- **Tool Call Execution English Localization**: Localized status messages while the backend is executing tools when using the English interface.

### Fixed
- **Undo/Redo Tooltips i18n**: Action labels in undo/redo tooltips are now fully translated based on user language (was hardcoded in French from backend). Includes prepositional forms per language (FR: "de l'", "du", "de la" / EN: "of").

## [1.0.67] - 2026-07-16

### Added
- **Notification Center 🔔**: Integrated a notification menu in the top right of the main header to keep track of system updates and financial health reports.
- **Proactive Periodic Financial Reports (AI) 🧠**: Receive automated reports written in short summaries by the Ollama AI assistant. Reports include a visual status indicator (🟢, 🟡, 🔴) calculated based on current spendable balance, regular expenses, and anomalies.
- **1-Click Deep Dive 💬**: An option within financial report notifications lets you immediately launch a pre-populated AI chat session for detailed explanations about your report.
- **Privacy & Settings ⚙️**: Periodic reports are **disabled by default**. You can enable them and choose their frequency (daily, weekly, or monthly) at any time under the **Configuration (Ollama Settings)** tab.
- **Paycheck Rejection Assistant 💸**: New correction helper modal activated when rejecting a paycheck, suggesting alternate income candidates and allowing periods to be declared as unpaid.

### Fixed
- **Background notification on chat abandonment**: Implemented disconnected/detached handling of the SSE streaming connection (`_streamDetached`). The client continues receiving the response in the background without interrupting Ollama or causing SSE abort errors, ensuring reliable automated DB saves of the response.
- **Notification on generation completion**: Create a system notification `"AI Response Available 💬"` on the server only when the generation is fully finalized and the message is persisted. Clicking this notification redirects to the correct chat session with the full answer.
- **FastAPI dependency signature errors**: Corrected internal calls to `edit_message` and `regenerate` forwarding to `send_message` to explicitly pass the `db=db` parameter, preventing `Depends object has no attribute query` errors.
- **Notification panel UX**: Clicking a notification no longer abruptly closes the dropdown menu, and changes the cursor to default pointer style once marked as read.
- **12-Month Pay History Continuity 📅**: The history modal now displays all months without "holes" using placeholder records with a definition button.
- **Logical Cycle Start Date Calculation ⏰**: Fixed date range inversion caused by placeholder records erroneously shifting the cycle start date forward.
- **Targeted Period Validation 🎯**: Declaring a month as unpaid now correctly targets the chosen period with a 0 € override instead of defaulting to the active period.

## [1.0.66] - 2026-07-14

### Added
- **Timeline (Chronogramme) view for recurrences** with interactive month grids, day status badges (reconciled/skipped/pending), click-to-skip occurrences, and details panel expansion.
- **Improved Type Indicators**: Added 3px left borders with an outward glow effect (`box-shadow`) and dynamic type detection (resolving transfers like "Economie").
- **Sticky headers** in both table and chronogramme views for seamless scrolling.
- **Smart AI Chat scroll-lock** that suspends auto-scrolling if the user scrolls up during streaming.
- **Non-destructive skip mechanism** using a dedicated `is_skipped` transaction flag instead of zeroing out amounts.
- **Sanitization Wizard Enhancements**: Closure buttons directly in groups, and filtering of inactive templates.
- **Premium Recurrence Edit Modal** with 6-occurrence preview, yearly month selection, and unified transfer fields.
- **Enhanced Transaction Modal**: Added a direct "✏️ Modifier" button to edit recurrence templates from the transaction form, updated the "🔄 Récurrences" button to navigate to, scroll to, and highlight the corresponding recurrence row, and modernized the helper hint text to match these new features.
- **New Frequencies & Badges**: Added Weekly, Quarterly, and Semi-Annually options, sorting persistence, and status column.
- **Toast Notifications**: Stackable layout with z-index fixes.

### Changed
- Settings page loads Ollama models asynchronously to prevent freeze.
- Force-refresh occurrences on template edits.

## [1.0.65] - 2026-07-14

### Added
- **Recurrence Reconciliation Progress**:
  - Added a new **Progression** column in the recurrences table showing a visual progress bar (0-100%) of reconciled transactions for each recurrence template in the selected year.
  - Features premium styling with dynamic gradient colors: a success-green gradient (`#2ecc71` to `#27ae60`) for fully reconciled items (100%), and a modern accent-purple gradient otherwise.
  - Includes a text badge showing the percentage and reconciled count details (e.g., `75% (9/12)`).
  - Integrated full column sorting support (ascending and descending) for the progression values.

### Changed
- **Last Reconciled Transaction Amount Display**:
  - Updated the "Montant" column in the main recurrences table to display the amount of the latest reconciled transaction up to the selected year, falling back to the template default amount if no transactions have been reconciled yet.

## [1.0.64] - 2026-07-13

### Added
- **Cross-Browser History Month Filter**:
  - Replaced the inconsistent native `<input type="month">` with a dynamic `<select>` dropdown populated from unique database transaction months, ensuring full compatibility on Firefox and Safari.
  - Organized month options using `<optgroup>` year headers (e.g., `2026`, `2025`) and localized month names to dramatically reduce list height and visual clutter.
  - Added month navigation buttons (◀ and ▶) next to the select field, dynamically showing/hiding themselves based on navigable directions.
  - Synchronized and translated the `filter_all_months` key in both French and English locale files, preserving UTF-8 BOM encoding.

### Fixed
- **AI Chat Visual Pipeline & Error Capturing**:
  - Centralized bubble rendering inside a unified `formatMessageContent` helper to guarantee identical visual rendering (including spinners, collapsible thoughts, and cards) in both live streaming and history loading.
  - Secured the collapsible `🧠 Phase de réflexion` details view for reasoning models by using text-based placeholders (`___THINK_START___`) during markdown parsing to prevent DOMPurify from stripping custom tags.
  - Added a `1.0s` delay to tool status SSE events in the FastAPI backend to ensure live tool execution messages (like *"Interrogation du solde..."*) remain readable instead of disappearing instantly.
  - Resolved a critical silent error bug where streaming connection failures or empty responses were overwritten by the `finally` block reloading messages. Added a `hasError` guard to prevent database reloads when an error state is visible.

## [1.0.63] - 2026-07-13

### Fixed
- **Scoped Compact Mode Rules**:
  - Scoped all compact-mode table padding, button, and select overrides specifically to the `#recurrencesTableContainer` to prevent side effects on the dashboard and history tables.

## [1.0.62] - 2026-07-13

### Fixed
- **Recurrence Expanded Compact View**:
  - Reduced padding (`4px 8px`) and font size (`12px`) on inner input fields and rows when compact mode is active.
  - Fixed specificity bug on "Sauvegarder les modifications" (Save changes) button to preserve its legible size (`12px` font size and `4px 10px` padding) in compact mode.
  - Incremented stylesheet cache-buster query parameter to `v=7` to force instant update for all users.

## [1.0.61] - 2026-07-13

### Added
- **Recurrence Column Sorting**:
  - Interactive table headers (Description, Category, Frequency, Day, Amount, Annual Total) with visual sorting indicators (▲ / ▼).
  - Dynamic ascending and descending sort order persisted on `RecurrenceView`.
- **Integrated Changelog Viewer**:
  - Replaced single release notes popup with a scrollable list of all version releases parsed directly from the local `CHANGELOG.md` file (similar to Alanbix).
  - Docker volume mount for `CHANGELOG.md` to ensure synchronized updates.

## [1.0.60] - 2026-07-12

### Added
- **Comparative Trends Refactoring**:
  - Superimposed annual curves with calendar year (Jan 1st - Dec 31st) alignment and customizable year selector.
  - Redesigned Trends layout to display the chart and comparison table side-by-side on desktop viewports (70/30 split layout) and stacked on mobile viewports.
  - Compacted the comparison table by removing Min/Max columns to fit the side-by-side layout perfectly.
  - Introduced dynamic viewport height calculations (`calc(100vh - 330px)` / `calc(100vh - 400px)`) to fit Trends elements precisely without body or container scrollbars.
  - Interactivity & focus: clicking a year highlights its curve and dims other years, while updating stats cards dynamically.
  - Smooth X-axis zooming & panning using `chartjs-plugin-zoom` CDN, with a restyled "Reset Zoom" button.
  - Modern iOS-style toggle switch for the "Superpose years" checkbox.
- **Premium Recurrences View Redesign**:
  - Introduced 4 global stats cards (planned annual total, monthly average, active recurrence count, and reconciliation rate) at the top of the view.
  - Added a "Total annuel" column in the recurrence table showing the sum of actual operations for the selected year for each template.
  - Styled frequency columns using beautiful colored badges (blue for monthly, purple for yearly, green for bi-monthly).
  - Interactive chevron rotations (0 to 90 degrees) using smooth CSS transitions when unfolding recurrence instances.
- **System Polish**:
  - Implemented script load cache-busting version tags in `index.html`.

### Fixed
- Fixed table alignment on Trends page by wrapping blurred values in `<span>` tags rather than applying `privacy-blur` to `<td>` tags.
- Fixed year filtering initialization bug where unchecking a year initially failed to update the chart/table.
- Fixed SQLite database operational errors (disk I/O error) on WSL2/Docker volume mounts on Windows/NTFS by wrapping pragmas in robust exception handlers and falling back to DELETE rollback journal mode.
- Removed outdated and irrelevant "Other months" compare option for a cleaner, unified workspace.

## [1.0.59] - 2026-07-12

### Added
- Chat IA Premium: Double-column layout with sidebar for conversation sessions and main chat window.
- Context Compaction: AI context is dynamically compressed under a configurable threshold to fit in context window.
- Conversation Session persistence: selected conversation session and its precise scroll position are remembered (via sessionStorage) across tab switches.
- Added transaction duplication feature: duplicate any existing transaction with a single click (📋 button) pre-filling the entry form with today's date.
- Added "16K" quick setting option in config context size panel.
- System message endpoint `POST /api/chat/sessions/{id}/system-message` to add feedback messages without triggering AI generations.

### Fixed
- Fixed UI overlap bugs by moving message action buttons from absolute positioning to inline block elements inside bubbles.
- Fixed empty stream bug: chat UI now displays an explicit error message instead of failing silently when Ollama doesn't return content.
- Fixed stream delivery on non-tool routes: response is stream-chunked in all paths for a smooth rendering experience.
- Fixed XSS vulnerability: user message texts are now properly escaped with HTML entities.
- Fixed token usage indicator: correctly initialises based on the server's real Ollama config instead of defaulting to 4096.
- Fixed loop bug in session creation when no sessions exist.
- Fixed bubble edit size & look-and-feel: inline bubble text editor matches the exact width of the message bubble and uses a cleaner theme-integrated border.

## [1.0.58] - 2026-07-05

### Added
- English localization: translated 40+ remaining French-only keys in `en.json` (system prompts, category manager labels, UI fallbacks). Community contribution by [@Lloir](https://github.com/Lloir) (PR #1).
- Dynamic `<html lang>` attribute: now automatically reflects the user's selected language instead of being hardcoded.

### Fixed
- Fixed Docker image missing `/app/static` directory, causing `FileNotFoundError` crash on standalone deployments (e.g. Unraid) that don't use volume mounts.
- Reverted AI chat prompts (`chat.py`) to use French locale — the PR had hardcoded English, breaking the AI assistant for French-speaking users.

### Improved
- Budget envelope creation now scrolls to and highlights the new card with a glowing accent animation for visual confirmation.
- Added `.idea/`, `.vscode/` and other IDE config directories to `.gitignore` to prevent future contributors from accidentally committing editor settings.
## [1.0.57] - 2026-07-01

### Fixed
- Fixed implicit account pre-selection in the transaction entry form: browsers were silently pre-selecting the first account in the listbox, causing the inferred transaction type to default to `expense_var` instead of `neutral`, which incorrectly displayed variable expense categories before any account was chosen.
- Fixed SQLite `database is locked` errors (HTTP 500) occurring when multiple API endpoints are called concurrently on page load. Configured a 30-second busy timeout in SQLAlchemy connection args.
- Fixed transfer transactions showing an empty category dropdown. The "Compte vers compte" category was stored with type `neutral` instead of `transfer`. Added schema migration v5 to automatically reclassify all `neutral` categories as `transfer` on startup, ensuring correct behaviour for all users without manual intervention.
- Fixed "Neutre" category group in the Category Manager incorrectly appearing with transactions in the Synthesis view due to wrong category type assignment.

### Changed
- Categories of type `neutral` and `transfer` are now strictly separate in the transaction entry form. Each transaction type only shows its own matching categories.

## [1.0.56] - 2026-06-25

### Added
- Added manual `is_salary` flag to transactions (controllable via checkbox on income transaction edits).
- Added quick settings configurable pay category filter and minimum paycheck percentage threshold.
- Added a "Reject" (❌) action directly in the paycheck history modal (`payHistoryModal`) to quickly exclude false-positive paycheck detections.
- Added "piggy bank overflow" visual logic: when rest-to-live becomes negative, the amount color-codes to orange (consuming savings) or red (savings fully consumed). Savings progress bars in the sidebar, budget cards, savings summaries, and the budget details modal display dual-fill bars showing both theoretical and effective savings levels along with a negative badge showing the temporarily borrowed amount.
- Added date adjustment shortcuts (`◀` / `▶`), a today button (`📅`), and a clear button (`✕` for reconciliation date) positioned and distributed evenly directly below the date input fields in the transaction entry modal.
- Added dynamic button label translation (renaming "Annuler" to "Fermer") when "Garder ouvert" is active, persisted the keep-open toggle setting in local storage, and preserved all entered form fields upon saving when keep-open is on.
- Improved modal styling by expanding width to 580px and disabling flex-wrap on the footer to keep "Fermer" and "Enregistrer" buttons locked in place when the undo button appears.

### Changed
- Improved paycheck detection algorithm to ignore non-salary incomes using the new configurable threshold (defaults to 30% of average historical paycheck) and optional category filter, preventing small income transactions from advancing the pay period.
- Enhanced backup restoration process to automatically re-run database schema migrations (`init_db()`), preventing backend 500 errors when restoring legacy backups lacking newly introduced columns like `is_salary`.

## [1.0.55] - 2026-06-21

### Changed
- Optimized backend database query performance:
  - Restricted transaction loading in budget status calculations to only search within active budget date ranges (e.g. current year/month/custom ranges) rather than retrieving the entire history.
  - Optimized account balance queries to select only necessary columns (`amount`, `from_account_id`, `to_account_id`) to bypass expensive SQLAlchemy object hydration overhead.
  - Optimized paycheck prediction queries by fetching only required columns.
  - Resulted in a 5x to 15x speedup for dashboard stats and accounts endpoints, dropping reload times to under 100ms.

## [1.0.54] - 2026-06-21

### Changed
- Optimized Nginx configuration (`nginx.conf`) for Docker image / Unraid setups:
  - Enabled HTTP Keep-Alive for API routes by dynamically mapping the connection upgrade header.
  - Disabled Nginx proxy buffering (`proxy_buffering off;`) to avoid writing large API responses to disk, resolving major UI latency issues on Unraid/FUSE filesystems.
  - Enabled Gzip compression for proxied dynamic backend responses (`gzip_proxied any;`) to reduce bandwidth and speed up page load times.
