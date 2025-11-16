// src/app/api/advisor/route.ts
import { NextRequest, NextResponse } from "next/server";
import { searchGmu } from "@/server/searchGmu";

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const MAX_CONTEXT_CHARS = 9000;

type ChatMessage = { role: "user" | "assistant"; content: string };

export async function POST(req: NextRequest) {
  if (!GROQ_API_KEY) {
    return NextResponse.json(
      { error: "Missing GROQ_API_KEY" },
      { status: 500 }
    );
  }

  try {
    const body = await req.json();
    const message: string = body.message;
    const history: ChatMessage[] = body.history || [];

    if (!message || typeof message !== "string") {
      return NextResponse.json(
        { error: "Message is required" },
        { status: 400 }
      );
    }

    // 1️⃣ Search live GMU pages relevant to the question
    const gmuResults = await searchGmu(message, 4);

    let context = "No GMU pages were found for this question.";
    const sources: { label: string; title: string; url: string }[] = [];

    if (gmuResults.length > 0) {
      const parts: string[] = [];
      for (let i = 0; i < gmuResults.length; i++) {
        const r = gmuResults[i];
        // keep a short label for UI
        sources.push({
          label: `GMU Source ${i + 1}`,
          title: r.title || "GMU page",
          url: r.url,
        });

        const text = (r.content || "").replace(/\s+/g, " ").trim();
        parts.push(
          `Source ${i + 1}: ${r.title}\nURL: ${r.url}\nText:\n${text}\n`
        );
      }

      context = parts.join("\n\n---\n\n");

      // hard truncate context so Groq doesn't overflow
      if (context.length > MAX_CONTEXT_CHARS) {
        context = context.slice(0, MAX_CONTEXT_CHARS);
      }
    }

    const systemPrompt = `
You are an assistant for George Mason University students.

You are given:
- Live web-search snippets from official GMU websites (cs.gmu.edu, gmu.edu, registrar.gmu.edu, etc.).
- A student's question.

Rules:
- Base your answer primarily on the provided GMU snippets.
- If the snippets are incomplete or don't clearly answer, say so and recommend that the student check
  the linked GMU page or contact the relevant office.
- Do NOT invent specific emails, phone numbers, or policies that are not obviously stated in the text.
- Be clear, concise, and student-friendly.
`.trim();

    const userPrompt = `
Here are web results from GMU sites (may be truncated):

${context}

Student question:
${message}

Task:
Use the GMU snippets above to answer the student's question as accurately as you can.
Quote or paraphrase the policies, requirements, or instructions when relevant.
If you are not fully sure based on the text, say that clearly and suggest checking the source pages.
`.trim();

    const limitedHistory = history.slice(-4);

    const messagesForGroq = [
      { role: "system", content: systemPrompt },
      ...limitedHistory.map((m) => ({ role: m.role, content: m.content })),
      { role: "user", content: userPrompt },
    ];

    // 2️⃣ Call Groq to reason over that live GMU context
    const groqRes = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "llama-3.1-8b-instant",
          messages: messagesForGroq,
          temperature: 0.2,
        }),
      }
    );

    if (!groqRes.ok) {
      const errorText = await groqRes.text();
      console.error("Groq API error:", groqRes.status, errorText);
      return NextResponse.json(
        { error: `Groq API error ${groqRes.status}: ${errorText}` },
        { status: 500 }
      );
    }

    const data = await groqRes.json();
    const answer: string =
      data.choices?.[0]?.message?.content ||
      "Sorry, I couldn't generate a response.";

    return NextResponse.json({
      answer,
      sources,
    });
  } catch (err) {
    console.error("Server error:", err);
    return NextResponse.json(
      { error: "Server error processing request" },
      { status: 500 }
    );
  }
}
