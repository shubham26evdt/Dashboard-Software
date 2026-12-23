TALLY DASHBOARD
===============

Opening it
  Double-click the "Tally Dashboard" icon on the Desktop.
  (Or open a browser and go to  http://localhost:4000 )
  It also starts by itself when this computer starts.

Signing in
  Setup shows the first username and password. You choose your own password at
  the first sign-in, and the first one stops working.
  Forgotten it? Add the line  ADMIN_PASSWORD=your-new-password  to  app\.env ,
  save, double-click  restart.cmd , sign in, then remove the line again.

Adding your staff
  Sign in as the admin and click the people icon at the top right.
  - "Invite User": give their email, name, what they may do and a first password.
    No email is sent. Pass the details to them yourself.
  - "Users Permission" decides what each kind of user can see and do.
  - "Assign Users to Tally Group" decides whose customers a user sees, when
    "All Debtor Access" is off for their kind of user.
  On another computer in your office they open  http://THIS-COMPUTER'S-IP:4000
  (type  ipconfig  in Command Prompt to see the IP, the "IPv4 Address"). If it
  does not open, allow the program through Windows Firewall on this computer.

It only works while
  - Tally is open with your company loaded, and
  - Tally's server is switched on:
      TallyPrime:   F1 (Help) > Settings > Connectivity >
                    Client/Server configuration > "TallyPrime acts as" = Both, Port = 9000
      Tally.ERP 9:  Gateway of Tally > F12 (Configure) > Advanced Configuration >
                    "Tally.ERP 9 is acting as" = Both, Port = 9000
    (To see your version: press F1 > About, or look at the top right of the Tally screen.)

The dashboard works both ways with TallyPrime.
  - It READS your books every few seconds (receivables, payables, stock ...).
  - What you CREATE in the dashboard (Create Entries: invoices, receipts, ledgers,
    stock items, journals ...) is SENT INTO TallyPrime when you save it, as real
    vouchers and masters. Check each entry the way you would in Tally.
  - A top-bar message "N to send to TallyPrime" means some entries are not in Tally
    yet (for example because Tally was closed). They are sent when you click it, and
    by themselves once Tally answers again.
  - To make the dashboard read-only, open  app\.env  with Notepad, change
    TALLY_WRITE=on  to  TALLY_WRITE=off , save it and double-click  restart.cmd .
  - Contact details (email, phone) and payment terms you save for a customer are also
    written onto that customer's ledger in Tally. Nothing in Tally is ever blanked.
  - Banking To Tally: upload a bank statement (.xls, .xlsx or .csv), check the ledger
    suggested for each line, then "Approve & post". Each line becomes a Receipt, Payment
    or Contra voucher in Tally. The customers, suppliers and ledgers you pick must
    already exist in Tally. A line is never posted twice.
  - Entries that TallyPrime refuses show the reason. Tally also keeps a list of what
    it rejected in the file  Tally.imp  in its own folder.

If the dashboard says it cannot connect to TallyPrime
  1. Is TallyPrime open, with the company loaded?
  2. Is the server setting above saved?
  3. Open  http://localhost:9000  in a browser. It should say
     "TallyPrime Server is Running".

Changing a setting (TallyPrime address, company name, team names)
  Open the file  app\.env  in this folder with Notepad, change the line,
  save it, then double-click  restart.cmd .

Where things are
  Your saved information:   the "data" folder here.  Please back it up.
  A record of what happened: logs\app.log

Removing it
  Double-click  Uninstall.cmd . Your saved information is kept.

Updating
  Run the new setup file again. Your settings and information are kept.
