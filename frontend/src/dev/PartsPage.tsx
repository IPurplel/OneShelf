import { useState, type ReactNode } from "react";

import { ACCOUNT_COLOURS, ACCOUNT_ICONS, AccountBook, NewAccountBook } from "@/components/AccountBook";
import { Brand } from "@/components/Brand";
import { Button, IconButton, LinkButton } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog } from "@/components/Dialog";
import { Empty } from "@/components/Empty";
import { PasswordField, SearchField, Select, TextField } from "@/components/Field";
import { Ledge } from "@/components/Ledge";
import { MenuButton, type MenuEntry } from "@/components/Menu";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { Skeleton } from "@/components/Skeleton";
import { Switch } from "@/components/Switch";
import { TabPanel, Tabs } from "@/components/Tabs";
import { toast } from "@/components/Toast";
import { Toggle, Toggles } from "@/components/Toggle";
import { WorkCard, type CardWork } from "@/components/WorkCard";
import { ViewPicker, WorkGrid, WorkGridSkeleton, WorkRowSkeleton } from "@/components/WorkGrid";
import { WorkLead, WorkRow } from "@/components/WorkRow";
import { useI18n } from "@/i18n/i18n";
import type { WorkView } from "@/lib/workView";
import "./parts.css";

/* Every shared part in every state, in both themes; the button at the top changes the language and with it the
   direction. Only in the development build. Its words are examples, so they are here and not in strings.ts. */

const UNBROKEN = "Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft".repeat(3);
const LONG = "That time I was asked to write a title so long that nobody could read it to the end, and then had to live with it in every list, on every card and above every page";
const UNBROKEN_AR = "فأسقيناكموها".repeat(16);
const LONG_AR = "ذلك اليوم الذي طُلب مني فيه أن أكتب عنوانًا طويلًا لا يستطيع أحد أن يقرأه حتى آخره، ثم كان عليّ أن أعيش معه في كل قائمة وعلى كل بطاقة وفوق كل صفحة";

const cover = (ground: string, ink: string) => `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300"><rect width="200" height="300" fill="${ground}"/><circle cx="100" cy="128" r="58" fill="${ink}"/><rect x="36" y="226" width="128" height="12" fill="${ink}"/></svg>`)}`;

const COLOURS = ["ground", "surface", "sunken", "ink", "muted", "line", "edge", "pine", "pine-soft", "mark", "mark-soft", "mark-ink", "ledge", "danger", "danger-soft"];

function Part({ name, children }: { name: string; children: ReactNode }) {
  return <div className="parts__part"><h3>{name}</h3>{children}</div>;
}

function Parts({ theme }: { theme: "light" | "dark" }) {
  const { language } = useI18n();
  const say = (en: string, ar: string) => (language === "ar" ? ar : en);
  const [tab, setTab] = useState("all");
  const [toggled, setToggled] = useState(true);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("correct horse");
  const [query, setQuery] = useState("Dune");
  const [order, setOrder] = useState("new");
  const [on, setOn] = useState(true);
  const [view, setView] = useState<WorkView>("covers");
  const [picked, setPicked] = useState<readonly string[]>(["a"]);
  const [open, setOpen] = useState<"dialog" | "confirm" | "sheet" | "centre" | null>(null);
  const close = () => setOpen(null);
  const id = `parts-${theme}`;

  const works: CardWork[] = [
    { work_id: "a", title: say("The Silent Sea", "البحر الصامت"), cover_url: cover("#274690", "#f2d0a4"), fraction: 0.42 },
    { work_id: "b", title: say("Dune", "كثيب"), cover_url: cover("#c8553d", "#ffe1b3"), fraction: 1 },
    { work_id: "c", title: say(LONG, LONG_AR), cover_url: cover("#3a5a40", "#dad7cd"), content_type: "manga", availability: { ar: 12 } },
    { work_id: "d", title: say(UNBROKEN, UNBROKEN_AR), cover_url: null, content_type: "novel", availability: { en: 3, ar: 9 } },
    { work_id: "e", title: "夜は短し歩けよ乙女", cover_url: "/missing-cover.webp", content_type: "novel", availability: { ja: 1 } },
    { work_id: "f", title: "A", cover_url: cover("#f4f1de", "#e07a5f"), fraction: 0.01 },
    { work_id: null, title: say("Not on the shelf yet", "ليس على الرف بعد"), cover_url: cover("#14213d", "#fca311"), content_type: "comic" },
  ];
  const menu: MenuEntry[] = [
    { label: say("Go on reading", "تابع القراءة"), icon: "play", to: "/dev/parts" },
    { label: say("Add to a shelf", "أضِف إلى رف"), icon: "plus", note: say("2 shelves", "رفّان") },
    { label: say("Not possible now", "غير ممكن الآن"), icon: "clock", disabled: true },
    "rule",
    { label: say("Take off the shelf", "أزِل من الرف"), icon: "trash", danger: true },
  ];
  const cards = works.map((work) => <WorkCard key={work.title} work={work} menu={work.work_id === null ? undefined : menu} fresh={work.work_id === "a" ? 3 : 0}
    onOpen={() => {}} problem={work.title === "A" ? say("The download failed. Try again.", "فشل التنزيل. حاول مرة أخرى.") : null}
    status={work.work_id === null ? say("Added to your shelf", "أُضيف إلى رفّك") : null} />);

  return (
    <section className="parts__theme" data-resolved-theme={theme} aria-labelledby={id}>
      <h2 id={id}>{theme === "light" ? say("Light", "فاتح") : say("Dark", "داكن")}</h2>

      <Part name="Colours">
        <div className="parts__colours">{COLOURS.map((each) => <div key={each} className="parts__colour"><span style={{ background: `var(--${each})` }} />{each}</div>)}</div>
      </Part>
      <Part name="Type">
        <div>
          <p style={{ fontSize: "var(--text-xxl)", fontWeight: 600 }}>{say("Every story on one shelf", "كل القصص على رف واحد")}</p>
          <p style={{ fontSize: "var(--text-xl)", fontWeight: 600 }}>{say("Every story on one shelf", "كل القصص على رف واحد")}</p>
          <p style={{ fontSize: "var(--text-l)", fontWeight: 500 }}>{say("Every story on one shelf", "كل القصص على رف واحد")}</p>
          <p>{say("Every story on one shelf, 0123456789", "كل القصص على رف واحد، ٠١٢٣٤٥٦٧٨٩")}</p>
          <p style={{ fontSize: "var(--text-s)", color: "var(--muted)" }}>{say("Every story on one shelf, 0123456789", "كل القصص على رف واحد، ٠١٢٣٤٥٦٧٨٩")}</p>
        </div>
        <p className="brand"><Brand /></p>
      </Part>

      <Part name="Button, LinkButton">
        <div className="parts__line">
          <Button variant="primary" icon="play">{say("Go on reading", "تابع القراءة")}</Button>
          <Button icon="downloads">{say("Download", "نزّل")}</Button>
          <Button variant="ghost">{say("Not now", "ليس الآن")}</Button>
          <Button variant="danger" icon="trash">{say("Delete", "احذف")}</Button>
          <LinkButton to="/dev/parts">{say("A link", "رابط")}</LinkButton>
        </div>
        <div className="parts__line">
          <Button variant="primary" busy>{say("Busy", "مشغول")}</Button>
          <Button variant="primary" disabled>{say("Disabled", "معطّل")}</Button>
          <Button disabled>{say("Disabled", "معطّل")}</Button>
          <Button variant="primary" large>{say("Large", "كبير")}</Button>
        </div>
        <Button variant="primary" wide>{say("As wide as its place", "بعرض مكانه")}</Button>
        <Button icon="book">{say(UNBROKEN, UNBROKEN_AR)}</Button>
      </Part>
      <Part name="IconButton, MenuButton">
        <div className="parts__line">
          <IconButton icon="bell" label={say("Notifications, 3 new", "الإشعارات، 3 جديدة")} count={3} />
          <IconButton icon="downloads" label={say("Downloads, 120", "التنزيلات، 120")} count={120} />
          <IconButton icon="star" label={say("Favorite", "المفضلة")} aria-pressed />
          <IconButton icon="close" label={say("Close", "إغلاق")} disabled />
          <MenuButton label={say("More for Dune", "المزيد عن كثيب")} title={say("Dune", "كثيب")} entries={menu} />
        </div>
      </Part>
      <Part name="Tabs, TabPanel">
        <Tabs id={`${id}-tabs`} label={say("Your shelf", "رفّك")} value={tab} onChange={setTab} tabs={[
          { id: "all", label: say("All", "الكل"), count: 312 }, { id: "reading", label: say("Reading", "أقرؤها"), count: 14 },
          { id: "new", label: say("New chapters", "فصول جديدة"), count: 3 }, { id: "unread", label: say("Not started", "لم تبدأ") },
          { id: "done", label: say("Finished", "أنهيتها") }]} />
        <TabPanel id={`${id}-tabs`} value={tab}>{say("What the chosen tab shows.", "ما تعرضه علامة التبويب المختارة.")}</TabPanel>
      </Part>
      <Part name="Toggles, Toggle">
        <Toggles label={say("Filters", "التصفية")} line>
          <Toggle on={toggled} onClick={() => setToggled(!toggled)}>{say("Arabic", "العربية")}</Toggle>
          <Toggle on={false} icon="flame">{say("Popular", "رائج")}</Toggle>
          <Toggle on={false} disabled>{say("Disabled", "معطّل")}</Toggle>
          {["manga", "manhwa", "manhua", "comic", "novel", "book"].map((each) => <Toggle key={each} on={false}>{each}</Toggle>)}
        </Toggles>
      </Part>
      <Part name="TextField, PasswordField, SearchField, Select">
        <div className="parts__fields">
          <TextField label={say("Name", "الاسم")} value={name} onChange={setName} placeholder={say("Sara", "سارة")} />
          <TextField label={say("Name", "الاسم")} value={say("Sara", "سارة")} onChange={() => {}}
                     problem={say("Another account already has this name.", "هذا الاسم مستخدم في حساب آخر.")} />
          <PasswordField label={say("Password", "كلمة المرور")} value={password} onChange={setPassword} autoComplete="new-password"
                         hint={say("At least 6 characters. Leave it empty for none.", "6 أحرف على الأقل، أو اتركها فارغة.")} />
          <Select label={say("Order", "الترتيب")} value={order} onChange={setOrder} options={[
            { value: "new", label: say("Newest first", "الأحدث أولًا") }, { value: "title", label: say("By title", "حسب العنوان") }]} />
          <TextField label={say("Disabled", "معطّل")} value="…" onChange={() => {}} disabled />
          <SearchField label={say("Search for a title", "ابحث عن عنوان")} value={query} onChange={setQuery} />
        </div>
        <SearchField large label={say("A large one, on the page for searching", "حقل كبير لصفحة البحث")} value="" onChange={() => {}} />
      </Part>
      <Part name="Switch">
        <div className="parts__panel">
          <Switch label={say("Keep me signed in on this device", "أبقني داخلًا على هذا الجهاز")} on={on} onChange={setOn} />
          <Switch label={say("Download new chapters", "نزّل الفصول الجديدة")} hint={say("When a series on your shelf has one.", "عندما يصدر فصل لسلسلة على رفّك.")} on={!on} onChange={() => setOn(!on)} />
          <Switch label={say("Disabled", "معطّل")} on disabled onChange={() => {}} />
        </div>
      </Part>
      <Part name="Dialog, ConfirmDialog, Sheet, Toast">
        <div className="parts__line">
          <Button onClick={() => setOpen("dialog")}>Dialog</Button>
          <Button onClick={() => setOpen("confirm")}>ConfirmDialog</Button>
          <Button onClick={() => setOpen("sheet")}>Sheet</Button>
          <Button onClick={() => setOpen("centre")}>Sheet centre</Button>
          <Button onClick={() => toast.success(say("Added to your shelf", "أُضيف إلى رفّك"), { label: say("Undo", "تراجع"), onSelect: () => {} })}>toast.success</Button>
          <Button onClick={() => toast.error(say("That did not work. Try again.", "لم ينجح ذلك. حاول مرة أخرى."))}>toast.error</Button>
        </div>
        {open === "dialog" && <Dialog title={say("A new shelf", "رف جديد")} onClose={close} actions={<><Button onClick={close}>{say("Cancel", "إلغاء")}</Button><Button variant="primary" onClick={close}>{say("Make shelf", "أنشئ الرف")}</Button></>}>
          <TextField label={say("Name", "الاسم")} value={name} onChange={setName} /></Dialog>}
        {open === "confirm" && <ConfirmDialog danger title={say("Delete 12 files?", "حذف 12 ملفًا؟")} confirmLabel={say("Delete files", "احذف الملفات")} onCancel={close} onConfirm={close}
          body={say("The files are deleted from your computer. What you have read stays.", "تُحذف الملفات من حاسوبك. ويبقى ما قرأته محفوظًا.")} />}
        {(open === "sheet" || open === "centre") && <Sheet title={say(LONG, LONG_AR)} place={open === "centre" ? "centre" : "side"} onClose={close}
          foot={<Button variant="primary" wide onClick={close}>{say("Done", "تم")}</Button>}><p>{say(UNBROKEN, UNBROKEN_AR)}</p>{works.map((work) => <p key={work.title}>{work.title}</p>)}</Sheet>}
      </Part>

      <Part name="WorkRow, WorkLead">
        <WorkRow title={say(`Go on reading, ${theme}`, theme === "light" ? "تابع القراءة، فاتح" : "تابع القراءة، داكن")} to="/dev/parts" lead={
          <WorkLead work={works[0]!} line={say("Chapter 12, page 8 of 24", "الفصل 12، صفحة 8 من 24")}><Button variant="primary" icon="play">{say("Go on reading", "تابع القراءة")}</Button></WorkLead>}>
          {cards.slice(1)}
        </WorkRow>
        <WorkRow title={say(`With only two, ${theme}`, theme === "light" ? "اثنان فقط، فاتح" : "اثنان فقط، داكن")}>{cards.slice(0, 2)}</WorkRow>
        <WorkRowSkeleton />
      </Part>
      <Part name="WorkGrid, WorkCard, ViewPicker">
        <ViewPicker view={view} onChange={setView} />
        <WorkGrid view={view} label={say("Works", "الأعمال")}>{cards}</WorkGrid>
        <WorkGrid view="list" label={say("As a list", "كقائمة")}>{cards.slice(0, 4)}</WorkGrid>
        <WorkGrid label={say("Choosing several", "اختيار عدة أعمال")}>
          {works.slice(0, 4).map((work) => <WorkCard key={work.title} work={work} chosen={picked.includes(work.work_id!)}
            onChoose={(chosen) => setPicked(chosen ? [...picked, work.work_id!] : picked.filter((each) => each !== work.work_id))} />)}
        </WorkGrid>
        <WorkGridSkeleton count={7} />
      </Part>
      <Part name="Ledge"><div><Ledge /><br /><Ledge read={0.3} /><br /><Ledge read={1} /></div></Part>
      <Part name="AccountBook">
        <div className="parts__line">{ACCOUNT_ICONS.map((icon, at) => <AccountBook key={icon} icon={icon} color={ACCOUNT_COLOURS[at]!} size="standing" chosen={at === 1} locked={at % 2 === 0} />)}<NewAccountBook /></div>
        <div className="parts__line">{ACCOUNT_ICONS.map((icon, at) => <AccountBook key={icon} icon={icon} color={ACCOUNT_COLOURS[at]!} />)}</div>
        <div className="parts__line">{ACCOUNT_ICONS.map((icon, at) => <AccountBook key={icon} icon={icon} color={ACCOUNT_COLOURS[at]!} size="tiny" />)}</div>
      </Part>

      <Part name="Notice">
        <Notice>{say("New chapters are looked for every six hours.", "نبحث عن الفصول الجديدة كل ست ساعات.")}</Notice>
        <Notice kind="success">{say("The library has been saved.", "حُفظت المكتبة.")}</Notice>
        <Notice kind="problem" title={say("The source does not answer", "المصدر لا يستجيب")} action={<Button>{say("Try again", "حاول مرة أخرى")}</Button>}>{say(UNBROKEN, UNBROKEN_AR)}</Notice>
      </Part>
      <Part name="Empty">
        <Empty title={say("Your shelf is empty", "رفّك فارغ")} action={<Button variant="primary">{say("Find something to read", "ابحث عن شيء تقرؤه")}</Button>}>
          {say("What you add stands here, with the place you are in.", "ما تضيفه يقف هنا، مع الموضع الذي وصلت إليه.")}
        </Empty>
      </Part>
      <Part name="Skeleton"><Skeleton /><Skeleton shape="rows" count={2} /></Part>
    </section>
  );
}

export function PartsPage() {
  const { toggleLanguage, t } = useI18n();
  return (
    <div className="screen parts">
      <h1 className="screen__title">Parts</h1>
      <div className="parts__line"><Button icon="language" onClick={toggleLanguage}>{t("header.language")}</Button></div>
      <Parts theme="light" />
      <Parts theme="dark" />
    </div>
  );
}
