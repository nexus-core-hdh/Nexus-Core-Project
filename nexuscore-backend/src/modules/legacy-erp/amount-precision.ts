import { PrismaService } from '../../prisma/prisma.service';

// Monetary precision used when posting (shared by invoice JVs, manual GL voucher posting and
// Financial Receipt posting). Kept in its own module so services can share it without importing
// each other.

const DEFAULT_AMOUNT_DECIMALS = 4; // the system's own default Amount precision (Decimal Parameters)

/** Amount precision for posting: General Settings › Decimal Parameters "amount" when configured, else 4. */
export async function amountDecimals(prisma: PrismaService): Promise<number> {
  const row = await prisma.screenParameter.findFirst({ where: { screenKey: 'system:decimal-parameters', paramKey: 'amount' } });
  const n = Number(row?.value);
  return row && Number.isInteger(n) && n >= 0 && n <= 6 ? n : DEFAULT_AMOUNT_DECIMALS;
}

/** Today's date (server local), YYYY-MM-DD — the date of a reversal voucher. */
export const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
