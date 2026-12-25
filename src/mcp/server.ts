import { MCP_TOOLS, handleMcpToolCall } from "./tools.js";
import { createInterface } from "node:readline";
import { errorMessage } from "../utils/errors.js";

export class OrkestraMcpServer {
  start(): void {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: false,
    });

    rl.on("line", async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      try {
        const req: unknown = JSON.parse(trimmed);
        if (typeof req !== "object" || req === null || Array.isArray(req)) {
          throw new Error("Request must be a JSON object");
        }
        const res = await this.handleRequest(req as Record<string, unknown>);
        if (res) {
          process.stdout.write(JSON.stringify(res) + "\n");
        }
      } catch (err) {
        const errorRes = {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32700,
            message: "Parse error",
            data: errorMessage(err),
          },
        };
        process.stdout.write(JSON.stringify(errorRes) + "\n");
      }
    });
  }

  private async handleRequest(request: Record<string, unknown>): Promise<unknown> {
    const id = request.id;
    const method = request.method;
    const params =
      typeof request.params === "object" && request.params !== null
        ? (request.params as Record<string, unknown>)
        : {};

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: "orkestra-mcp-server",
            version: "1.0.0",
          },
        },
      };
    }

    if (method === "notifications/initialized") {
      return null;
    }

    if (method === "ping") {
      return {
        jsonrpc: "2.0",
        id,
        result: {},
      };
    }

    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: MCP_TOOLS,
        },
      };
    }

    if (method === "tools/call") {
      const name = typeof params.name === "string" ? params.name : "";
      const rawArgs = params.arguments;
      const toolArgs =
        typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};
      try {
        const result = await handleMcpToolCall(name, toolArgs);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(result, null, 2),
              },
            ],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: `Error executing ${name}: ${errorMessage(err)}`,
              },
            ],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`,
      },
    };
  }
}
