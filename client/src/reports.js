import { CircleDollarSign, PackageMinus, PackagePlus, Scale, UserRoundCheck, UserRoundCog, UserRoundX, Wallet } from 'lucide-react';

export const REPORT_CATEGORIES = [
  { id: 'sales', label: 'Sales & collections' },
  { id: 'customers', label: 'Customers & items' },
  { id: 'books', label: 'Books & statements' },
];

/**
 * The report catalogue. `stat` picks the headline number shown on the card from
 * the /api/reports summary (`key`) and how to print it (`format`).
 */
export const REPORTS = [
  {
    id: 'sales-manager',
    category: 'sales',
    title: 'Sales Manager Report',
    description: 'Sales and collection performance of each of your managers.',
    icon: UserRoundCog,
    stat: { label: 'Managers', key: 'managers', format: 'count' },
  },
  {
    id: 'debtor-summary',
    category: 'sales',
    title: 'Debtor Summary',
    description: 'Outstanding receivables summarised party-wise with ageing.',
    icon: Wallet,
    stat: { label: 'Total sales', key: 'totalSales', format: 'rupees' },
  },
  {
    id: 'top-customers',
    category: 'customers',
    title: 'Top Customers',
    description: 'Customers with the highest sales during a time period.',
    icon: UserRoundCheck,
    stat: { label: 'Tracked', key: 'customers', format: 'count' },
  },
  {
    id: 'inactive-customer',
    category: 'customers',
    title: 'Inactive Customer',
    description: 'Customers with no sales recorded during a time period.',
    icon: UserRoundX,
    stat: { label: 'Inactive', key: 'inactiveCustomers', format: 'count' },
  },
  {
    id: 'top-item',
    category: 'customers',
    title: 'Top Item',
    description: 'Items with the highest sales during a time period.',
    icon: PackagePlus,
    stat: { label: 'Items', key: 'items', format: 'count' },
  },
  {
    id: 'inactive-item',
    category: 'customers',
    title: 'Inactive Item',
    description: 'Items with no movement recorded during a time period.',
    icon: PackageMinus,
    // Item-level movement is not part of the TallyPrime sync, so there is no figure to show yet.
    stat: { label: 'No movement', key: null, format: 'count', note: 'Item movement is not synced from TallyPrime yet' },
  },
  {
    id: 'profit-loss',
    category: 'books',
    title: 'Profit & Loss',
    description: 'Summary of your revenue, expenses and net profit.',
    icon: CircleDollarSign,
  },
  {
    id: 'balance-sheet',
    category: 'books',
    title: 'Balance Sheet',
    description: 'Summary of your assets, liabilities and equity as on date.',
    icon: Scale,
  },
];
