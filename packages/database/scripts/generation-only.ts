export function assertGenerationCommand(command = process.argv[2]): void {
  if (command !== "generate" && command !== "validate") {
    throw new Error("Client subsets allow only generate/validate");
  }
}
