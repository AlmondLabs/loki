import { describe, expect, test } from "bun:test";
import { decodeFormElicitationAnswers, formElicitationToQuestions } from "../daemon/acp/elicitation.ts";

describe("formElicitationToQuestions and decodeFormElicitationAnswers", () => {
  test("reads requestedSchema.required and collapses paired optional _other fields into the parent question", () => {
    const parsed = formElicitationToQuestions({
      message: "Two questions",
      requestedSchema: {
        type: "object",
        properties: {
          q1: {
            type: "string",
            title: "How should we close it out in Jira?",
            enum: ["Comment + transition to Deployed", "Comment only"],
          },
          q1_other: {
            type: "string",
            title: "Other",
          },
          q2: {
            type: "string",
            title: "How should restored crm_calls select its outbound DID?",
            oneOf: [
              { const: "optional_team", title: "Optional team with default" },
              { const: "single_did", title: "Pin single DID" },
            ],
          },
          q2_other: {
            type: "string",
            title: "Other (q2_other)",
          },
          notes: {
            type: "string",
            title: "Extra notes",
          },
          confirm: {
            type: "boolean",
            title: "Apply now?",
          },
        },
        required: ["q1"],
      },
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.input.questions).toHaveLength(4);
    expect(parsed?.input.questions.map((q) => q.question)).toEqual([
      "How should we close it out in Jira?",
      "How should restored crm_calls select its outbound DID?",
      "Extra notes",
      "Apply now?",
    ]);
    expect(parsed?.input.questions[0].required).toBeUndefined();
    expect(parsed?.input.questions[1].required).toBe(false);
    expect(parsed?.input.questions[2].required).toBe(false);
    expect(parsed?.input.questions[3]).toEqual({
      question: "Apply now?",
      options: [{ label: "Yes" }, { label: "No" }],
      allow_other: false,
      required: false,
    });

    const content = decodeFormElicitationAnswers(parsed?.fields ?? [], {
      answers: {
        "How should we close it out in Jira?": "Comment only",
        "How should restored crm_calls select its outbound DID?": "Use team header fallback",
      },
    });
    expect(content).toEqual({
      q1: "Comment only",
      q2_other: "Use team header fallback",
    });
  });

  test("required enum with an Other option strips duplicate Other and sets both parent enum and companion _other when custom text is given", () => {
    const parsed = formElicitationToQuestions({
      message: "Pick mode",
      requestedSchema: {
        type: "object",
        properties: {
          mode: {
            type: "string",
            title: "Mode",
            oneOf: [
              { const: "fast", title: "Fast" },
              { const: "other", title: "Other" },
            ],
          },
          mode_other: {
            type: "string",
            title: "Custom mode",
          },
        },
        required: ["mode"],
      },
    });

    expect(parsed?.input.questions).toHaveLength(1);
    expect(parsed?.input.questions[0].options).toEqual([{ label: "Fast" }]);
    const content = decodeFormElicitationAnswers(parsed?.fields ?? [], {
      answers: { Mode: "Balanced" },
    });
    expect(content).toEqual({
      mode: "other",
      mode_other: "Balanced",
    });
  });

  test("collapses paired *_other fields when requestedSchema.required is omitted", () => {
    const parsed = formElicitationToQuestions({
      message: "JD decisions",
      requestedSchema: {
        type: "object",
        properties: {
          q1: {
            type: "string",
            title: "What work mode?",
            enum: ["On-site", "Hybrid"],
          },
          q1_other: {
            type: "string",
            title: "Other",
          },
          q2: {
            type: "string",
            title: "What intern duration?",
            enum: ["6 months", "3-6 months"],
          },
          q2_other: {
            type: "string",
            title: "Other (q2_other)",
          },
        },
      },
    });

    expect(parsed?.input.questions).toHaveLength(2);
    expect(parsed?.input.questions.map((q) => q.question)).toEqual(["What work mode?", "What intern duration?"]);
    const content = decodeFormElicitationAnswers(parsed?.fields ?? [], {
      answers: {
        "What work mode?": "Remote",
        "What intern duration?": "6 months",
      },
    });
    expect(content).toEqual({
      q1_other: "Remote",
      q2: "6 months",
    });
  });

  test("collapses non-adjacent *_other fields grouped at the end of properties", () => {
    const parsed = formElicitationToQuestions({
      message: "Grouped schema",
      requestedSchema: {
        type: "object",
        properties: {
          q1: { type: "string", title: "Work mode", enum: ["On-site", "Hybrid"] },
          q2: { type: "string", title: "Duration", enum: ["6 months", "3 months"] },
          q1_other: { type: "string", title: "Other" },
          q2_other: { type: "string", title: "Other" },
        },
        required: ["q1", "q2"],
      },
    });

    expect(parsed?.input.questions).toHaveLength(2);
    expect(parsed?.input.questions.map((q) => q.question)).toEqual(["Work mode", "Duration"]);
    const content = decodeFormElicitationAnswers(parsed?.fields ?? [], {
      answers: { "Work mode": "Hybrid", Duration: "4 months" },
    });
    expect(content).toEqual({ q1: "Hybrid", q2_other: "4 months" });
  });

  test("array question with paired _other splits selected options from custom text and preserves stripped Other value", () => {
    const parsed = formElicitationToQuestions({
      message: "Pick targets",
      requestedSchema: {
        type: "object",
        properties: {
          targets: {
            type: "array",
            title: "Targets",
            items: {
              anyOf: [
                { const: "us-east", title: "US East" },
                { const: "eu-west", title: "EU West" },
                { const: "other", title: "Other" },
              ],
            },
          },
          targets_other: {
            type: "string",
            title: "Other targets",
          },
        },
        required: ["targets"],
      },
    });

    expect(parsed?.input.questions).toHaveLength(1);
    expect(parsed?.input.questions[0].options).toEqual([{ label: "US East" }, { label: "EU West" }]);
    const content = decodeFormElicitationAnswers(parsed?.fields ?? [], {
      answers: { Targets: "US East, ap-south" },
      answer_lists: { Targets: ["US East", "ap-south"] },
    });
    expect(content).toEqual({
      targets: ["us-east", "other"],
      targets_other: "ap-south",
    });
  });
});
