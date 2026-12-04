import { expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import Page from "./page";

test("home page shows the starter heading", () => {
  render(<Page />);
  expect(
    screen.getByRole("heading", { level: 1, name: /To get started/ }),
  ).toBeDefined();
});
