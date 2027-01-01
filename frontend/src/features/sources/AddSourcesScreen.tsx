import { Link, useNavigate, useParams } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { usePageTitle } from "@/app/pageTitle";
import { LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Icon } from "@/components/Icon";
import { TabPanel, Tabs } from "@/components/Tabs";
import { MakeSource } from "@/features/generator/MakeSource";
import { useI18n } from "@/i18n/i18n";
import { InstallPanel } from "./InstallPanel";
import { RegistryPanel } from "./RegistryPanel";
import "./sources.css";

const WAYS = { list: RegistryPanel, file: InstallPanel, make: MakeSource } as const;
type Way = keyof typeof WAYS;

/** Three ways to a new source: from the published list, from a file, or made from a site one can read. */
export function AddSourcesScreen() {
  const { t } = useI18n();
  const { account } = useAccounts();
  const { way: asked } = useParams();
  const navigate = useNavigate();
  const way: Way = asked !== undefined && Object.hasOwn(WAYS, asked) ? asked as Way : "list";
  const Chosen = WAYS[way];
  usePageTitle(t("sources.add"));

  if (!account.is_manager) {
    return <section className="screen screen--narrow"><Empty level={1} title={t("sources.add")} action={<LinkButton to="/me">{t("me.title")}</LinkButton>}>{t("error.code.managerRequired")}</Empty></section>;
  }
  return (
    <section className="screen screen--narrow">
      <Link className="screen__back" to="/sources"><Icon name="back" size={20} />{t("sources.title")}</Link>
      <h1 className="screen__title">{t("sources.add")}</h1>
      <Tabs id="add" label={t("sources.add")} value={way} onChange={(next) => navigate(`/sources/add/${next}`, { replace: true })}
            tabs={(Object.keys(WAYS) as Way[]).map((id) => ({ id, label: t(`add.way.${id}`) }))} />
      <TabPanel id="add" value={way} className="stack"><Chosen /></TabPanel>
    </section>
  );
}
