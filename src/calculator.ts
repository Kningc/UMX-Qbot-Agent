export class ExpressionParser {
  private index = 0;

  public constructor(private readonly expression: string) {}

  public parse(): number {
    const result = this.parseExpression();
    this.skipWhitespace();
    if (this.index !== this.expression.length) {
      throw new Error(`无法识别第 ${this.index + 1} 个字符`);
    }
    if (!Number.isFinite(result) || Math.abs(result) > 1e100) {
      throw new Error("计算结果超出允许范围");
    }
    return result;
  }

  private parseExpression(): number {
    let value = this.parseTerm();
    while (true) {
      if (this.consume("+")) value += this.parseTerm();
      else if (this.consume("-")) value -= this.parseTerm();
      else return value;
    }
  }

  private parseTerm(): number {
    let value = this.parseUnary();
    while (true) {
      if (this.consume("*")) value *= this.parseUnary();
      else if (this.consume("/")) {
        const divisor = this.parseUnary();
        if (divisor === 0) throw new Error("不能除以零");
        value /= divisor;
      } else if (this.consume("%")) {
        const divisor = this.parseUnary();
        if (divisor === 0) throw new Error("不能除以零");
        value %= divisor;
      } else return value;
    }
  }

  private parseUnary(): number {
    if (this.consume("+")) return this.parseUnary();
    if (this.consume("-")) return -this.parseUnary();
    return this.parsePower();
  }

  private parsePower(): number {
    const value = this.parsePrimary();
    return this.consume("^") ? value ** this.parseUnary() : value;
  }

  private parsePrimary(): number {
    if (this.consume("(")) {
      const value = this.parseExpression();
      if (!this.consume(")")) throw new Error("缺少右括号");
      return value;
    }
    this.skipWhitespace();
    const match = this.expression
      .slice(this.index)
      .match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iu);
    if (!match) throw new Error(`第 ${this.index + 1} 个字符应为数字`);
    this.index += match[0].length;
    return Number(match[0]);
  }

  private consume(character: string): boolean {
    this.skipWhitespace();
    if (this.expression[this.index] !== character) return false;
    this.index += 1;
    return true;
  }

  private skipWhitespace(): void {
    while (/\s/u.test(this.expression[this.index] ?? "")) this.index += 1;
  }
}

export function evaluateExpression(expression: string): number {
  if (expression.length === 0 || expression.length > 128) {
    throw new Error("表达式长度必须为 1 到 128 个字符");
  }
  return new ExpressionParser(expression).parse();
}
