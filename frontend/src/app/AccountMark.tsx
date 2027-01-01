import { AccountBook } from "@/components/AccountBook";
import { Icon } from "@/components/Icon";
import { useAccounts } from "./accounts";

/** Who is reading, in the bar and the tabs: their book where several people read, a person where there is nobody to tell apart. */
export function AccountMark({ size }: { size: "tiny" | "small" }) {
  const { account, accounts } = useAccounts();
  return accounts.length > 1 && account.name !== "" ? <AccountBook icon={account.icon} color={account.color} size={size} /> : <Icon name="person" size={24} />;
}
