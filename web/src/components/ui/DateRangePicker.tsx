import { t, locale, displayDay } from "../../i18n";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  addDays,
  addMonths,
  calendarDate,
  calendarDays,
  clampDate,
  isDateAvailable,
  orderedRange,
  rangeDays,
  type DateRange,
} from "./calendar";
import { resolveDropdownStyle } from "./selectPosition";
import styles from "./DateRangePicker.module.scss";

interface DateRangePickerProps {
  value: DateRange;
  onChange: (value: DateRange) => void;
  today: string;
}

type Selection = "start" | "end" | "complete";
const MIN_DATE = "1900-01-01";
const MAX_DATE = "9999-12-31";
// CPA accepts at most 366 inclusive calendar days per report.
const MAX_DAYS = 366;
const displayDate = (value: string) =>
  value ? displayDay(value) : t("请选择");

function CalendarIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      aria-hidden="true"
    >
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M16 3v4M8 3v4M3 11h18" />
    </svg>
  );
}

export function DateRangePicker({
  value,
  onChange,
  today,
}: DateRangePickerProps) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusDay = useRef(false);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [selection, setSelection] = useState<Selection>("start");
  const [hovered, setHovered] = useState("");
  const [active, setActive] = useState(value.start);
  const [month, setMonth] = useState(value.start.slice(0, 7));
  const [twoMonths, setTwoMonths] = useState(false);
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const monthCount = twoMonths ? 2 : 1;
  const months = Array.from({ length: monthCount }, (_, index) =>
    addMonths(`${month}-01`, index).slice(0, 7),
  );
  const min =
    selection === "end" && draft.start
      ? clampDate(addDays(draft.start, -(MAX_DAYS - 1)), MIN_DATE, MAX_DATE)
      : MIN_DATE;
  const max =
    selection === "end" && draft.start
      ? clampDate(addDays(draft.start, MAX_DAYS - 1), MIN_DATE, MAX_DATE)
      : MAX_DATE;
  const available = (date: string) => isDateAvailable(date, min, max);
  const previewEnd =
    selection === "end" && hovered && available(hovered) ? hovered : draft.end;
  const highlighted =
    draft.start && previewEnd
      ? orderedRange(draft.start, previewEnd)
      : { start: draft.start, end: draft.start };
  const complete = Boolean(
    draft.start &&
    draft.end &&
    draft.start <= draft.end &&
    rangeDays(draft.start, draft.end) <= MAX_DAYS,
  );

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }, []);

  function show() {
    if (open) {
      close();
      return;
    }
    const start = clampDate(value.start || today, MIN_DATE, MAX_DATE);
    setDraft(value);
    setSelection("start");
    setHovered("");
    setActive(start);
    setMonth(start.slice(0, 7));
    setPosition(null);
    focusDay.current = true;
    setOpen(true);
  }

  function select(date: string) {
    if (!available(date)) return;
    setActive(date);
    setHovered("");
    if (selection !== "end" || !draft.start) {
      setDraft({ start: date, end: "" });
      setSelection("end");
    } else {
      setDraft(orderedRange(draft.start, date));
      setSelection("complete");
    }
  }

  function apply() {
    if (!complete) return;
    if (draft.start !== value.start || draft.end !== value.end) onChange(draft);
    close();
  }

  function moveTo(date: string) {
    const next = clampDate(date, min, max);
    focusDay.current = true;
    setActive(next);
    const nextMonth = next.slice(0, 7);
    if (nextMonth < month) setMonth(nextMonth);
    else if (nextMonth > months.at(-1)!)
      setMonth(addMonths(`${nextMonth}-01`, -(monthCount - 1)).slice(0, 7));
  }

  function navigate(amount: number) {
    focusDay.current = false;
    setHovered("");
    setMonth(addMonths(`${month}-01`, amount).slice(0, 7));
    setActive(clampDate(addMonths(active, amount), min, max));
  }

  function edit(part: "start" | "end") {
    setSelection(part);
    setHovered("");
    // The summary buttons keep focus; day navigation resumes with Tab.
    focusDay.current = false;
    const next = draft[part] || draft.start || today;
    setActive(next);
    if (next.slice(0, 7) < month || next.slice(0, 7) > months.at(-1)!)
      setMonth(next.slice(0, 7));
  }

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      if (!trigger.current) return;
      const wide = window.innerWidth >= 620;
      setTwoMonths(wide);
      setPosition(
        resolveDropdownStyle(
          trigger.current.getBoundingClientRect(),
          window.innerWidth,
          window.innerHeight,
          wide ? 600 : 300,
          440,
        ),
      );
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const observer = new ResizeObserver(update);
    if (trigger.current) observer.observe(trigger.current);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      observer.disconnect();
    };
  }, [open]);

  useLayoutEffect(() => {
    if (
      open &&
      (active.slice(0, 7) < month || active.slice(0, 7) > months.at(-1)!)
    ) {
      setMonth(active.slice(0, 7));
      return;
    }
    if (open && position && focusDay.current) {
      panel.current
        ?.querySelector<HTMLButtonElement>(`[data-date="${active}"]`)
        ?.focus({ preventScroll: true });
      focusDay.current = false;
    }
  }, [open, active, month, twoMonths, !!position]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent | FocusEvent) => {
      if (
        event.target instanceof Node &&
        !panel.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        close(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open, close]);

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Tab") {
      const buttons = Array.from(
        panel.current?.querySelectorAll<HTMLButtonElement>(
          'button:not(:disabled):not([tabindex="-1"])',
        ) || [],
      );
      const first = buttons[0],
        last = buttons.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
      return;
    }
    if (!(event.target instanceof HTMLElement) || !event.target.dataset.date)
      return;
    const weekday = calendarDate(active).getUTCDay();
    const next = {
      ArrowLeft: () => addDays(active, -1),
      ArrowRight: () => addDays(active, 1),
      ArrowUp: () => addDays(active, -7),
      ArrowDown: () => addDays(active, 7),
      Home: () => addDays(active, -weekday),
      End: () => addDays(active, 6 - weekday),
      PageUp: () => addMonths(active, event.shiftKey ? -12 : -1),
      PageDown: () => addMonths(active, event.shiftKey ? 12 : 1),
    }[event.key];
    if (next) {
      event.preventDefault();
      moveTo(next());
    }
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        aria-label={t(
          "日期范围：{0} 至 {1}",
          displayDate(value.start),
          displayDate(value.end),
        )}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={show}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            if (!open) show();
          }
        }}
      >
        <CalendarIcon />
        <span>{displayDate(value.start)}</span>
        <span className={styles.separator} aria-hidden="true">
          —
        </span>
        <span>{displayDate(value.end)}</span>
      </button>
      {open &&
        position &&
        createPortal(
          <div
            ref={panel}
            id={id}
            className={styles.panel}
            style={position}
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${id}-title`}
            onKeyDown={handleKeys}
          >
            <div className={styles.header}>
              <span id={`${id}-title`} className={styles.title}>
                {" "}
                {t("选择日期范围")}{" "}
              </span>
              <button
                type="button"
                className={styles.close}
                aria-label={t("关闭日历")}
                onClick={() => close()}
              >
                ×
              </button>
            </div>
            <div className={styles.summary}>
              {(["start", "end"] as const).map((part) => (
                <button
                  key={part}
                  type="button"
                  className={styles.boundary}
                  aria-label={
                    part === "start" ? t("选择开始日期") : t("选择结束日期")
                  }
                  aria-pressed={selection === part}
                  disabled={part === "end" && !draft.start}
                  onClick={() => edit(part)}
                >
                  <span>
                    {part === "start" ? t("开始日期") : t("结束日期")}
                  </span>
                  <strong>{displayDate(draft[part])}</strong>
                </button>
              ))}
            </div>
            <div
              className={`${styles.months} ${twoMonths ? styles.twoMonths : ""}`}
              onMouseLeave={() => setHovered("")}
            >
              {months.map((visibleMonth, monthIndex) => (
                <div key={monthIndex} className={styles.month}>
                  <div className={styles.monthHeading}>
                    {monthIndex === 0 && (
                      <button
                        type="button"
                        className={`${styles.nav} ${styles.previous}`}
                        aria-label={t("上个月")}
                        disabled={month <= min.slice(0, 7)}
                        onClick={() => navigate(-1)}
                      >
                        ‹
                      </button>
                    )}
                    <span aria-live="polite">
                      {locale === "zh-CN"
                        ? `${Number(visibleMonth.slice(0, 4))} 年 ${Number(visibleMonth.slice(5, 7))} 月`
                        : new Intl.DateTimeFormat(locale, {
                            year: "numeric",
                            month: "long",
                            timeZone: "UTC",
                          }).format(
                            new Date(visibleMonth + "-01T12:00:00Z"),
                          )}{" "}
                    </span>
                    {monthIndex === monthCount - 1 && (
                      <button
                        type="button"
                        className={`${styles.nav} ${styles.next}`}
                        aria-label={t("下个月")}
                        disabled={months.at(-1)! >= max.slice(0, 7)}
                        onClick={() => navigate(1)}
                      >
                        ›
                      </button>
                    )}
                  </div>
                  <table
                    className={styles.calendar}
                    role="grid"
                    aria-label={t("{0} 日期", visibleMonth)}
                    aria-multiselectable="true"
                  >
                    <thead>
                      <tr>
                        {[
                          t("日"),
                          t("一"),
                          t("二"),
                          t("三"),
                          t("四"),
                          t("五"),
                          t("六"),
                        ].map((day) => (
                          <th key={day} scope="col">
                            {day}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {Array.from({ length: 6 }, (_, week) => (
                        <tr key={week}>
                          {calendarDays(visibleMonth)
                            .slice(week * 7, week * 7 + 7)
                            .map((date) => {
                              if (date.slice(0, 7) !== visibleMonth)
                                return <td key={date} />;
                              const inRange = Boolean(
                                highlighted.start &&
                                date >= highlighted.start &&
                                date <= highlighted.end,
                              );
                              const endpoint =
                                date === highlighted.start ||
                                date === highlighted.end;
                              return (
                                <td
                                  key={date}
                                  aria-selected={inRange}
                                  className={[
                                    inRange ? styles.inRange : "",
                                    date === highlighted.start
                                      ? styles.rangeStart
                                      : "",
                                    date === highlighted.end
                                      ? styles.rangeEnd
                                      : "",
                                  ].join(" ")}
                                >
                                  <button
                                    type="button"
                                    data-date={date}
                                    aria-label={date}
                                    aria-current={
                                      date === today ? "date" : undefined
                                    }
                                    tabIndex={date === active ? 0 : -1}
                                    disabled={!available(date)}
                                    className={[
                                      styles.day,
                                      date === today ? styles.today : "",
                                      endpoint ? styles.selected : "",
                                    ].join(" ")}
                                    onClick={() => select(date)}
                                    onMouseEnter={() => setHovered(date)}
                                    onFocus={() => setHovered(date)}
                                  >
                                    {Number(date.slice(8, 10))}
                                  </button>
                                </td>
                              );
                            })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
            <div className={styles.footer}>
              <span role="status">
                {selection === "end"
                  ? t("请选择结束日期")
                  : selection === "complete" && complete
                    ? t(
                        "已选 {0} 天",
                        String(rangeDays(draft.start, draft.end)),
                      )
                    : t("请选择开始日期")}
              </span>
              <div className={styles.actions}>
                <button type="button" onClick={() => close()}>
                  {" "}
                  {t("取消")}{" "}
                </button>
                <button
                  type="button"
                  className={styles.apply}
                  disabled={!complete}
                  onClick={apply}
                >
                  {" "}
                  {t("确定")}{" "}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
