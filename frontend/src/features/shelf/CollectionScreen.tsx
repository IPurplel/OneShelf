import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { usePageTitle } from "@/app/pageTitle";
import { Button, LinkButton } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Empty } from "@/components/Empty";
import { Icon } from "@/components/Icon";
import { MenuButton } from "@/components/Menu";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { WorkCard } from "@/components/WorkCard";
import { ViewPicker, WorkGrid, WorkGridSkeleton } from "@/components/WorkGrid";
import { useI18n } from "@/i18n/i18n";
import { useWorkView } from "@/lib/workView";
import { NameDialog } from "./MyShelves";
import type { ShelfWork } from "./shelves";
import "./shelf.css";

/** One of your own shelves: everything on it, its name to change, and works to take off (never out of the library). */
export function CollectionScreen() {
  const { collectionId = "" } = useParams();
  const { t, tn, errorText } = useI18n();
  const navigate = useNavigate();
  const { data, error, reload } = useResource<{ id: string; name: string; works: ShelfWork[] }>(`/api/collections/${collectionId}`);
  usePageTitle(data?.name);
  const [view, setView] = useWorkView();
  const [asking, setAsking] = useState<"name" | "delete" | null>(null);
  const [busy, setBusy] = useState(false);

  const takeOff = (work: ShelfWork) => {
    const place = `/api/collections/${collectionId}/works/${work.work_id}`;
    const tell = (failure: unknown) => toast.error(errorText(failure));
    api.delete(place).then(() => {
      reload();
      toast.success(t("shelves.takenOff"), { label: t("shelves.undo"), onSelect: () => void api.post(place).then(reload, tell) });
    }, tell);
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api.delete(`/api/collections/${collectionId}`);
      navigate("/shelf?view=shelves", { replace: true });
    } catch (failure) {
      toast.error(errorText(failure));
      setBusy(false);
      setAsking(null);
    }
  };

  const back = <Link className="screen__back" to="/shelf?view=shelves"><Icon name="back" size={20} />{t("shelves.title")}</Link>;
  if (error !== null) {
    return <section className="screen">{back}<Notice kind="problem" action={<Button onClick={reload}>{t("reader.retry")}</Button>}>{error === "offline" ? t("state.offline") : error}</Notice></section>;
  }
  if (data === null) return <section className="screen">{back}<WorkGridSkeleton view={view} /></section>;
  return (
    <section className="screen shelf">
      {back}
      <header className="shelf__head">
        <h1 className="screen__title"><bdi>{data.name}</bdi></h1>
        {data.works.length > 0 && <ViewPicker view={view} onChange={setView} />}
        <MenuButton label={t("shelves.more", { name: data.name })} title={data.name} entries={[
          { label: t("shelves.rename"), onSelect: () => setAsking("name") },
          { label: t("shelves.delete"), danger: true, onSelect: () => setAsking("delete") },
        ]} />
      </header>
      {data.works.length === 0
        ? <Empty title={t("shelf.empty")} action={<LinkButton to="/shelf">{t("shelves.toShelf")}</LinkButton>}>{t("shelves.emptyShelf")}</Empty>
        : <>
          <p className="shelf__count">{tn("shelves.count", data.works.length)}</p>
          <WorkGrid view={view} label={data.name}>
            {data.works.map((work) => <WorkCard key={work.work_id} work={work} menu={[{ label: t("shelves.takeOff"), icon: "close", onSelect: () => takeOff(work) }]} />)}
          </WorkGrid>
        </>}
      {asking === "name" && <NameDialog title={t("shelves.rename")} action={t("shelves.save")} was={data.name} onClose={() => setAsking(null)}
                                        save={(name) => api.patch(`/api/collections/${collectionId}`, { name })} onSaved={reload} />}
      {asking === "delete" && <ConfirmDialog danger busy={busy} title={t("shelves.deleteTitle", { name: data.name })} body={t("shelves.deleteBody")}
                                             confirmLabel={t("shelves.delete")} onCancel={() => setAsking(null)} onConfirm={() => void remove()} />}
    </section>
  );
}
