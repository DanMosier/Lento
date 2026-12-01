/** One message in a conversation with an AI model about a take. */
export interface Turn {
  role: "user" | "assistant";
  content: string;
}

/** A finished answer, with its cost in US dollars when the service reports one (null for your own PC). */
export interface Answer {
  text: string;
  model: string;
  cost: number | null;
}
