import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowRightLeft,
  Banknote,
  Book,
  Box,
  CircleCheck,
  ClipboardCheck,
  CreditCard,
  FilePen,
  FileText,
  Landmark,
  LayoutGrid,
  NotebookText,
  ReceiptText,
  ShoppingBag,
  SquareCheckBig,
  StickyNote,
  Truck,
  Wallet,
} from 'lucide-react';
import { REPORTS } from './reports.js';

// The sidebar, top to bottom. `accent` tints the icon tile; `blurb` is what a section that is not
// built yet says it will do.
export const MENU = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutGrid },
  { id: 'collection', label: 'Collection Center', icon: ArrowDownToLine, accent: 'green' },
  { id: 'reports', label: 'Reports', icon: FileText, accent: 'teal' },
  {
    id: 'sales',
    label: 'Sales',
    icon: ReceiptText,
    children: [
      { id: 'sales/invoices', label: 'Invoices' },
      { id: 'sales/receipts', label: 'Receipts' },
      { id: 'sales/ledgers', label: 'Ledgers' },
    ],
  },
  {
    id: 'entries',
    label: 'Create Entries',
    icon: FilePen,
    children: [
      { id: 'entries/invoice', label: 'Invoice', icon: FileText },
      { id: 'entries/sales-order', label: 'Sales Order', icon: FileText },
      { id: 'entries/ledger', label: 'Ledger', icon: Book },
      { id: 'entries/purchase-bills', label: 'Purchase Bills', icon: CreditCard },
      { id: 'entries/purchase-order', label: 'Purchase Order', icon: SquareCheckBig },
      { id: 'entries/debit-note', label: 'Debit Note', icon: StickyNote },
      { id: 'entries/credit-note', label: 'Credit Note', icon: StickyNote },
      { id: 'entries/delivery-note', label: 'Delivery Note', icon: Truck },
      { id: 'entries/receipt-note', label: 'Receipt Note', icon: ClipboardCheck },
      { id: 'entries/stock-item', label: 'Stock Item', icon: Box },
      { id: 'entries/contra', label: 'Contra Entry', icon: ArrowLeftRight },
      { id: 'entries/stock-journal', label: 'Stock Journal', icon: ArrowRightLeft },
      { id: 'entries/receipts', label: 'Receipts', icon: Wallet },
      { id: 'entries/journals', label: 'Journals', icon: NotebookText },
    ],
  },
  {
    id: 'purchases',
    label: 'Purchases',
    icon: ShoppingBag,
    children: [
      { id: 'purchases/payables', label: 'Payables', icon: CreditCard },
      { id: 'purchases/bills', label: 'Bills', icon: CreditCard },
      { id: 'purchases/payments', label: 'Payment Done', icon: CircleCheck },
      { id: 'purchases/debit-notes', label: 'Debit Notes', icon: StickyNote },
    ],
  },
  {
    id: 'banking',
    label: 'Banking To Tally',
    icon: Landmark,
    accent: 'teal',
  },
  { id: 'stock', label: 'Stock Items', icon: Box },
  {
    id: 'pdcs',
    label: 'PDCs',
    icon: Banknote,
    accent: 'green',
    children: [
      { id: 'pdcs/received', label: 'Received', blurb: 'Post-dated cheques received from customers, with their dates and amounts, so none is forgotten.' },
      { id: 'pdcs/issued', label: 'Issued', blurb: 'Post-dated cheques given to suppliers, and when each one will be presented.' },
    ],
  },
];

/** The menu entry (and its parent) for a route path such as "sales/orders". */
export function findMenuEntry(path) {
  for (const item of MENU) {
    if (item.id === path) return { item, parent: null };
    const child = item.children?.find((c) => c.id === path);
    if (child) return { item: { ...child, icon: child.icon ?? item.icon, note: item.note }, parent: item };
  }
  const report = REPORTS.find((r) => `reports/${r.id}` === path);
  if (report) return { item: { id: path, label: report.title, icon: report.icon }, parent: MENU.find((m) => m.id === 'reports') };
  return null;
}
