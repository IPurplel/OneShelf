import type { ComponentType } from "react";
import {
  AlertCircle, ArrowLeft, BarChart3, Bell, Bookmark, BookOpen, Cat, Check, ChevronLeft, ChevronRight, Clock, Compass, Coffee,
  Crown, Download, Eye, EyeOff, FileCheck, Flame, Folder, FolderUp, Globe, HardDrive, History, Home, Info, Languages, LayoutGrid,
  Leaf, Library, List, ListOrdered, Lock, LogOut, Maximize2, Minimize2, Moon, MoreHorizontal, Pin, Play, Plus, Quote, Rocket, Search,
  Settings, SlidersHorizontal, Square, Star, Tag, Trash2, User, Users, X, ZoomIn, ZoomOut,
} from "lucide-react";
import { Archive, ChevronFirst, ChevronLast, Copy, MonitorSmartphone, Pencil, RefreshCw, Share2 } from "lucide-react";

const ICONS = {
  home: Home, search: Search, shelf: Library, read: BookOpen, following: Bookmark, downloads: Download, sources: Globe,
  settings: Settings, bell: Bell, attention: AlertCircle, info: Info, more: MoreHorizontal, close: X, grid: LayoutGrid,
  large: Square, list: List, stats: BarChart3, tag: Tag, star: Star, history: History, folder: Folder, folderUp: FolderUp,
  trash: Trash2, storage: HardDrive, back: ArrowLeft, chevronStart: ChevronLeft, chevronEnd: ChevronRight, skipStart: ChevronFirst, skipEnd: ChevronLast,
  fullscreen: Maximize2, fullscreenExit: Minimize2, sliders: SlidersHorizontal, contents: ListOrdered, pin: Pin,
  discover: Compass, check: Check, flame: Flame, quote: Quote, plus: Plus, play: Play, clock: Clock, eye: Eye, eyeOff: EyeOff, lock: Lock,
  language: Languages, person: User, people: Users, leave: LogOut, saved: FileCheck, zoomIn: ZoomIn, zoomOut: ZoomOut,
  book: BookOpen, leaf: Leaf, cat: Cat, rocket: Rocket, moon: Moon, coffee: Coffee, crown: Crown,
  edit: Pencil, devices: MonitorSmartphone, refresh: RefreshCw, backup: Archive, copy: Copy, share: Share2,
} satisfies Record<string, ComponentType<{ size?: number; strokeWidth?: number }>>;

export type IconName = keyof typeof ICONS;

/** These point along the line of reading, so they turn around with it. */
const DIRECTIONAL = new Set<IconName>(["back", "chevronStart", "chevronEnd", "skipStart", "skipEnd", "leave"]);

/** A line drawing beside words, or inside a button that has a name. It is never read out. */
export function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  const Drawing = ICONS[name];
  return <Drawing size={size} strokeWidth={1.8} aria-hidden="true" className={DIRECTIONAL.has(name) ? "icon--flip" : undefined} />;
}
