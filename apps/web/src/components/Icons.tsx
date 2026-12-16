import type { ComponentType, SVGProps } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Command,
  Compass,
  Copy,
  Eye,
  Feather,
  History,
  Lightbulb,
  Lock,
  Maximize2,
  MessageSquare,
  Moon,
  MoreHorizontal,
  NotebookText,
  Paperclip,
  PenLine,
  Play,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Send,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Upload,
  X,
  type LucideProps
} from "lucide-react";

export type IconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & {
  small?: boolean;
  size?: number;
};

export type PanelIconProps = IconProps & {
  active?: boolean;
};

function renderLucide(
  Component: ComponentType<LucideProps>,
  { small, size, className = "", ...rest }: IconProps,
  defaultSize = 16,
  extraProps?: Partial<LucideProps>
) {
  const px = size ?? (small ? 15 : defaultSize);
  const cls = `icon ${small ? "icon-sm" : ""} ${className}`.trim();
  return (
    <Component
      className={cls}
      size={px}
      strokeWidth={1.5}
      absoluteStrokeWidth
      aria-hidden="true"
      {...extraProps}
      {...(rest as LucideProps)}
    />
  );
}

/**
 * Bespoke 1:1 pixel-snapped 16x16 Left Sidebar Toggle icon
 * with active sidebar tinted fill (fillOpacity="0.24").
 */
export function PanelLeftIcon({
  active = true,
  small,
  size,
  className = "",
  ...rest
}: PanelIconProps) {
  const px = size ?? (small ? 15 : 16);
  const cls = `icon ${small ? "icon-sm" : ""} ${className}`.trim();
  return (
    <svg
      className={cls}
      width={px}
      height={px}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {active ? (
        <rect
          x="2.25"
          y="3.25"
          width="3.5"
          height="9.5"
          rx="0.75"
          fill="currentColor"
          fillOpacity="0.24"
          stroke="none"
        />
      ) : null}
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
      <path d="M6.25 3v10" />
    </svg>
  );
}

/**
 * Bespoke 1:1 pixel-snapped 16x16 Right Sidebar Toggle icon
 * with active sidebar tinted fill (fillOpacity="0.24").
 */
export function PanelRightIcon({
  active = true,
  small,
  size,
  className = "",
  ...rest
}: PanelIconProps) {
  const px = size ?? (small ? 15 : 16);
  const cls = `icon ${small ? "icon-sm" : ""} ${className}`.trim();
  return (
    <svg
      className={cls}
      width={px}
      height={px}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {active ? (
        <rect
          x="10.25"
          y="3.25"
          width="3.5"
          height="9.5"
          rx="0.75"
          fill="currentColor"
          fillOpacity="0.24"
          stroke="none"
        />
      ) : null}
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
      <path d="M9.75 3v10" />
    </svg>
  );
}

export function ArrowLeftIcon(props: IconProps) {
  return renderLucide(ArrowLeft, props, 16);
}

export function ArrowRightIcon(props: IconProps) {
  return renderLucide(ArrowRight, props, 16);
}

export function ArrowUpRightIcon(props: IconProps) {
  return renderLucide(ArrowUpRight, props, 15);
}

export function BookIcon(props: IconProps) {
  return renderLucide(BookOpen, props, 16);
}

export function CheckIcon(props: IconProps) {
  return renderLucide(Check, props, 15);
}

export function ChevronDownIcon(props: IconProps) {
  return renderLucide(ChevronDown, props, 15);
}

export function ChevronRightIcon(props: IconProps) {
  return renderLucide(ChevronRight, props, 15);
}

export function CloseIcon(props: IconProps) {
  return renderLucide(X, props, 16);
}

export function EditIcon(props: IconProps) {
  return renderLucide(PenLine, props, 15);
}

export function EyeIcon(props: IconProps) {
  return renderLucide(Eye, props, 16);
}

export function FeatherIcon(props: IconProps) {
  return renderLucide(Feather, props, 16);
}

export function HistoryIcon(props: IconProps) {
  return renderLucide(History, props, 16);
}

export function LockIcon(props: IconProps) {
  return renderLucide(Lock, props, 14);
}

export function MessageIcon(props: IconProps) {
  return renderLucide(MessageSquare, props, 16);
}

export function NotebookIcon(props: IconProps) {
  return renderLucide(NotebookText, props, 16);
}

export function PlusIcon(props: IconProps) {
  return renderLucide(Plus, props, 16);
}

export function RefreshIcon(props: IconProps) {
  return renderLucide(RefreshCw, props, 16);
}

export function RotateCcwIcon(props: IconProps) {
  return renderLucide(RotateCcw, props, 15);
}

export function SearchIcon(props: IconProps) {
  return renderLucide(Search, props, 16);
}

export function SendIcon(props: IconProps) {
  return renderLucide(Send, props, 16);
}

export function SparklesIcon(props: IconProps) {
  return renderLucide(Sparkles, props, 16);
}

export function StopIcon(props: IconProps) {
  return renderLucide(Square, props, 15, { fill: "currentColor" });
}

export function TrashIcon(props: IconProps) {
  return renderLucide(Trash2, props, 15);
}

export function UploadIcon(props: IconProps) {
  return renderLucide(Upload, props, 18);
}

export function AlertIcon(props: IconProps) {
  return renderLucide(AlertTriangle, props, 16);
}

export function AlertTriangleIcon(props: IconProps) {
  return renderLucide(AlertTriangle, props, 15);
}

export function CompassIcon(props: IconProps) {
  return renderLucide(Compass, props, 16);
}

export function LightbulbIcon(props: IconProps) {
  return renderLucide(Lightbulb, props, 15);
}

export function PaperclipIcon(props: IconProps) {
  return renderLucide(Paperclip, props, 15);
}

export function MoreHorizontalIcon(props: IconProps) {
  return renderLucide(MoreHorizontal, props, 16);
}

export function ScaleIcon(props: IconProps) {
  return renderLucide(Scale, props, 16);
}

export function FolderArchiveIcon(props: IconProps) {
  return renderLucide(Archive, props, 16);
}

export function CommandIcon(props: IconProps) {
  return renderLucide(Command, props, 15);
}

export function MaximizeIcon(props: IconProps) {
  return renderLucide(Maximize2, props, 15);
}

export function CopyIcon(props: IconProps) {
  return renderLucide(Copy, props, 15);
}

export function PrinterIcon(props: IconProps) {
  return renderLucide(Printer, props, 15);
}

export function PlayIcon(props: IconProps) {
  return renderLucide(Play, props, 15);
}

export function SunIcon(props: IconProps) {
  return renderLucide(Sun, props, 15);
}

export function MoonIcon(props: IconProps) {
  return renderLucide(Moon, props, 15);
}
