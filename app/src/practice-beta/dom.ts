/**
 * The beta practice screen's own page and settings. It puts its markup (view.html, a copy of Practice's with "beta-"
 * before every id) into the page the first time it loads. Its settings start as Practice's, but what is changed here is
 * kept apart, so trying something in the beta never changes the usual Practice screen.
 */
import { store as shared } from "../core/app";
import view from "./view.html?raw";
import "./beta.css";

document.getElementById("view-practice-beta")!.innerHTML = view;

/** An element of the beta screen, by the id its twin has in Practice. */
export const $ = <T extends HTMLElement>(id: string) => document.getElementById(`beta-${id}`) as T;

export const store = {
  get: <T>(key: string): T | null => shared.get<T>(`beta.${key}`) ?? shared.get<T>(key),
  set: (key: string, value: unknown): void => shared.set(`beta.${key}`, value),
};
