/**
 * Play live's own page and settings. It puts its markup (view.html, a copy of Practice's with "live-" before every id,
 * and the video) into the page the first time it loads. Its settings start as Practice's, but what is changed here is
 * kept apart, so nothing done here changes the usual Practice screen.
 */
import { store as shared } from "../core/app";
import view from "./view.html?raw";
import "./live.css";

document.getElementById("view-play-live")!.innerHTML = view;

/** An element of Play live, by its id without "live-" (the id its twin has in Practice). */
export const $ = <T extends HTMLElement>(id: string) => document.getElementById(`live-${id}`) as T;

export const store = {
  get: <T>(key: string): T | null => shared.get<T>(`live.${key}`) ?? shared.get<T>(key),
  set: (key: string, value: unknown): void => shared.set(`live.${key}`, value),
};
