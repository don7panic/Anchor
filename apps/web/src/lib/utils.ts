import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Keep absent optional props absent when forwarding to UI primitives. */
type DefinedProps<T> = { [K in keyof T]?: Exclude<T[K], undefined> } & Pick<
  T,
  { [K in keyof T]-?: undefined extends T[K] ? never : K }[keyof T]
>;
export function definedProps<T extends object>(props: T): DefinedProps<T> {
  return Object.fromEntries(
    Object.entries(props).filter(([, value]) => value !== undefined),
  ) as DefinedProps<T>;
}
