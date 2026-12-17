TALLY CONNECTOR
===============

What it does
  It links the TallyPrime on THIS computer to your dashboard.
  The dashboard reads your books through it, and what you create in the dashboard
  (invoices, receipts, ledgers ...) is written into TallyPrime through it.
  It only makes outgoing connections to the dashboard: nothing has to be opened on
  your router, and TallyPrime is never exposed to the internet.

Opening it
  Double-click the "Tally Connector" icon on the Desktop.
  It also starts by itself, in the background, when this computer starts.

First time only
  The window asks for two things. Both are shown by the dashboard's owner:
    1. Dashboard address   (for example  http://192.168.1.10:4000 )
    2. Connection key      (for example  K7QM-X2PD-9TWA-HF4C )
  Type them, press Connect, and the status turns green: "Your TallyPrime is Connected".
  (If you were given a ready-made setup, it is already connected.)

It only works while
  - this computer is on and TallyPrime is open with your company loaded, and
  - TallyPrime's server is switched on:
      TallyPrime:   F1 (Help) > Settings > Connectivity >
                    Client/Server configuration > "TallyPrime acts as" = Both, Port = 9000
      Tally.ERP 9:  Gateway of Tally > F12 (Configure) > Advanced Configuration >
                    "Tally.ERP 9 is acting as" = Both, Port = 9000
    Test it: open  http://localhost:9000  in a browser. It should say
    "TallyPrime Server is Running".

The window
  My Companies   the companies open in TallyPrime, when they last synced, their status
                 (green = working, red = something to fix: the reason is written above)
                 "Manually Sync Now" asks the dashboard to read TallyPrime right away.
  Settings       Dashboard address and key, TallyPrime's address and port,
                 Sync Interval (minutes), Auto Sync, Reverse Sync.
                   Auto Sync     the dashboard reads TallyPrime by itself on the timer.
                   Reverse Sync  lets the dashboard write entries into TallyPrime.
                                 Switch it off to make the link read-only.
  Support        a checklist of what is working, what to do if TallyPrime does not
                 answer, and what happened recently.
  Logout         forgets the key on this computer (nothing is deleted anywhere).

If the status is red
  Read the sentence under "Your TallyPrime is Disconnected". Usually:
  - TallyPrime is closed, or its server is off (see above), or
  - the dashboard is not running, or this computer cannot reach its address, or
  - the connection key was changed on the dashboard (copy it again).
  Closing the window does NOT stop the connector; it keeps working in the background.

Where things are
  Settings:  the "data" folder here (config.json). It holds the key: do not share it.
  A record of what happened:  logs\app.log
  Restart it:  double-click  restart.cmd

Removing it
  Double-click  Uninstall.cmd .

Updating
  Run the new setup file again. Your settings are kept.
