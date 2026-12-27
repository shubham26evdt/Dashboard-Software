import { useEffect, useState } from 'react';
import MainNav from './components/Sidebar.jsx';
import TopBar from './components/TopBar.jsx';
import Dashboard from './pages/Dashboard.jsx';
import CollectionCenter from './pages/CollectionCenter.jsx';
import Placeholder from './pages/Placeholder.jsx';
import Reports from './pages/Reports.jsx';
import Invoices from './pages/Invoices.jsx';
import Receipts from './pages/Receipts.jsx';
import Ledgers from './pages/Ledgers.jsx';
import Clients from './pages/Clients.jsx';
import Team from './pages/Team.jsx';
import ProviderHome from './pages/ProviderHome.jsx';
import ResetNotice from './components/ResetNotice.jsx';
import { routeKeys } from '../../server/shared/permissions.js';
import { useAuth } from './auth.jsx';
import StockItems from './pages/StockItems.jsx';
import BankingToTally from './pages/Banking.jsx';
import CashBank from './pages/CashBank.jsx';
import { CardEntries, EntryLedgers, EntryReceipts, PurchaseBillsInbox, SalesOrders } from './pages/Entries.jsx';
import { DebitNotes, Payables, PaymentsMade, PurchaseBills } from './pages/Purchases.jsx';
import { DeliveryNotifier } from './components/Ticks.jsx';
import { useHashRoute, useTallyStatus } from './lib.js';

function NoAccess() {
  return (
    <div className="page">
      <div className="loading-card">You do not have access to this screen. Ask your admin if you need it.</div>
    </div>
  );
}

/** Create Entries pages that are a header and a table card: route -> entry kind. */
const CARD_ENTRY_PATHS = {
  'entries/purchase-order': 'purchase-order',
  'entries/debit-note': 'debit-note',
  'entries/credit-note': 'credit-note',
  'entries/delivery-note': 'delivery-note',
  'entries/receipt-note': 'receipt-note',
  'entries/stock-item': 'stock-item',
  'entries/contra': 'contra',
  'entries/stock-journal': 'stock-journal',
  'entries/journals': 'journals',
};

export default function App() {
  const { path, params } = useHashRoute();
  const [status, setStatus] = useTallyStatus();
  const { user, can, access } = useAuth();
  const provider = access.type === 'provider'; // the super admin, without support access
  const keys = routeKeys(path);
  // On a phone the menu is a drawer, opened from the top bar and closed by going somewhere.
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [path]);

  let page;
  if (provider && path !== 'admin/clients') page = <ProviderHome status={status} />;
  else if (keys && !keys.some(can)) page = <NoAccess />;
  else if (path === 'team') page = user?.canManageUsers ? <Team /> : <NoAccess />;
  else if (path === 'dashboard') page = <Dashboard status={status} />;
  else if (path === 'collection') page = <CollectionCenter params={params} />;
  else if (path === 'reports') page = <Reports status={status} />;
  else if (path === 'sales/invoices') page = <Invoices params={params} />;
  else if (path === 'sales/receipts') page = <Receipts params={params} />;
  else if (path === 'sales/ledgers') page = <Ledgers params={params} />;
  else if (path === 'purchases/bills') page = <PurchaseBills params={params} />;
  else if (path === 'purchases/payables') page = <Payables params={params} />;
  else if (path === 'purchases/payments') page = <PaymentsMade params={params} />;
  else if (path === 'purchases/debit-notes') page = <DebitNotes params={params} />;
  else if (path === 'cash-bank') page = <CashBank />;
  else if (path === 'banking') page = <BankingToTally />;
  else if (path === 'stock') page = <StockItems params={params} />;
  else if (path === 'entries/invoice') page = <Invoices params={params} initialTab="created" />;
  else if (path === 'entries/sales-order') page = <SalesOrders />;
  else if (path === 'entries/ledger') page = <EntryLedgers />;
  else if (path === 'entries/purchase-bills') page = <PurchaseBillsInbox />;
  else if (path === 'entries/receipts') page = <EntryReceipts params={params} />;
  else if (CARD_ENTRY_PATHS[path]) page = <CardEntries kind={CARD_ENTRY_PATHS[path]} />;
  else if (path === 'admin/clients') page = user?.canManageClients ? <Clients /> : <NoAccess />;
  else page = <Placeholder path={path} />;

  return (
    <div className="app">
      <div className="content">
        <div className="band">
          <TopBar status={status} onStatus={setStatus} onMenu={() => setMenuOpen(true)} />
          {menuOpen && <button type="button" className="nav-backdrop" aria-label="Close menu" onClick={() => setMenuOpen(false)} />}
          <MainNav route={path} open={menuOpen} />
        </div>
        <main className="main" key={`${path}?${params.get('q') ?? ''}`}>
          {access.type === 'support' && <p className="support-note">Support access: you are looking at this business’s books. Nothing can be changed.</p>}
          <ResetNotice />
          {page}
        </main>
      </div>
      <DeliveryNotifier />
    </div>
  );
}
