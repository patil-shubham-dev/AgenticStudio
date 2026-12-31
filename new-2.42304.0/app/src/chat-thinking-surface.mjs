// Marks the transcript surface as Chat so reasoning rows use Chat's folded,
// duration-labelled thinking step while Code keeps its existing presentation.
import { createContext, useContext } from "react";

export const ChatThinkingSurface = createContext(false);
export const useChatThinkingSurface = () => useContext(ChatThinkingSurface);
