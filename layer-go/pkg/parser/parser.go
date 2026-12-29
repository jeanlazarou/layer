package parser

import (
	"fmt"
	"slices"

	"github.com/jeanlazarou/layer/pkg/ast"
	"github.com/jeanlazarou/layer/pkg/lexer"
)

// Parser is a recursive descent parser for the Layer language
type Parser struct {
	tokens []lexer.Token
	pos    int
	gensym int // program-wide counter for generated parameter names (partial application)
}

// NewParser creates a new parser from a list of tokens
func NewParser(tokens []lexer.Token) *Parser {
	// Filter out comments
	filtered := make([]lexer.Token, 0, len(tokens))
	for _, t := range tokens {
		if t.Type != lexer.COMMENT {
			filtered = append(filtered, t)
		}
	}
	return &Parser{
		tokens: filtered,
		pos:    0,
	}
}

// error raises a parser error with position information
func (p *Parser) error(message string) error {
	token := p.current()
	return fmt.Errorf("parser error at %d:%d: %s", token.Line, token.Column, message)
}

// current returns the current token
func (p *Parser) current() lexer.Token {
	if p.pos < len(p.tokens) {
		return p.tokens[p.pos]
	}
	return p.tokens[len(p.tokens)-1] // EOF
}

// peek looks ahead at a token
func (p *Parser) peek(offset int) lexer.Token {
	pos := p.pos + offset
	if pos < len(p.tokens) {
		return p.tokens[pos]
	}
	return p.tokens[len(p.tokens)-1] // EOF
}

// advance consumes and returns the current token
func (p *Parser) advance() lexer.Token {
	token := p.current()
	if p.pos < len(p.tokens)-1 {
		p.pos++
	}
	return token
}

// expect expects a specific token type and consumes it
func (p *Parser) expect(tokenType lexer.TokenType) (lexer.Token, error) {
	token := p.current()
	if token.Type != tokenType {
		return token, p.error(fmt.Sprintf("expected %s, got %s", tokenType, token.Type))
	}
	return p.advance(), nil
}

// match checks if current token matches any of the given types
func (p *Parser) match(types ...lexer.TokenType) bool {
	current := p.current().Type
	for _, t := range types {
		if current == t {
			return true
		}
	}
	return false
}

// separator consumes the comma after an item of a list. The last item may do
// without one, or have one (a trailing comma).
func (p *Parser) separator(closing lexer.TokenType, symbol string) error {
	if p.match(lexer.COMMA) {
		p.advance()
		return nil
	}
	if !p.match(closing) {
		return p.error(fmt.Sprintf("expected ',' or '%s', got %s", symbol, p.current().Type))
	}
	return nil
}

// Parse parses the entire program
func (p *Parser) Parse() (*ast.Program, error) {
	var layersDirective *ast.LayersDirective
	var layerDeclarations []*ast.LayerDeclaration
	var mainExpression ast.Node

	// Parse @layers directive if present
	if p.match(lexer.AT) && p.peek(1).Type == lexer.LAYERS {
		directive, err := p.parseLayersDirective()
		if err != nil {
			return nil, err
		}
		layersDirective = directive
	}

	// Parse layer declarations
	for p.match(lexer.AT) && p.peek(1).Type == lexer.LAYER {
		decl, err := p.parseLayerDeclaration()
		if err != nil {
			return nil, err
		}
		layerDeclarations = append(layerDeclarations, decl)
	}

	// Parse main expression if present
	if !p.match(lexer.EOF) {
		expr, err := p.parseExpression()
		if err != nil {
			return nil, err
		}
		mainExpression = expr
	}

	// A program has a single main expression; anything after it would
	// otherwise be silently ignored.
	if !p.match(lexer.EOF) {
		if p.match(lexer.AT) && p.peek(1).Type == lexer.LAYER {
			return nil, p.error("@layer blocks must come before the main expression")
		}
		return nil, p.error(fmt.Sprintf("unexpected %s after the main expression (a program has one main expression; combine values with let ... in, or a list)", p.current().Type))
	}

	return &ast.Program{
		Base:              ast.Base{Line: 1, Column: 1},
		LayersDirective:   layersDirective,
		LayerDeclarations: layerDeclarations,
		MainExpression:    mainExpression,
	}, nil
}

// parseLayersDirective parses @layers [core, ui, debug] directive
func (p *Parser) parseLayersDirective() (*ast.LayersDirective, error) {
	start, err := p.expect(lexer.AT)
	if err != nil {
		return nil, err
	}

	if _, err := p.expect(lexer.LAYERS); err != nil {
		return nil, err
	}

	if _, err := p.expect(lexer.LBRACKET); err != nil {
		return nil, err
	}

	var layers []ast.LayerEntry
	for !p.match(lexer.RBRACKET) {
		nameToken, err := p.expect(lexer.IDENTIFIER)
		if err != nil {
			return nil, err
		}

		// Optional condition: <name> if <expr>
		var condition ast.Node
		if p.current().Type == lexer.IDENTIFIER && p.current().Value != nil && p.current().Value.(string) == "if" {
			p.advance() // consume "if"
			condition, err = p.parseExpression()
			if err != nil {
				return nil, err
			}
		}

		layers = append(layers, ast.LayerEntry{
			Name:      nameToken.Value.(string),
			Condition: condition,
			Line:      nameToken.Line,
			Column:    nameToken.Column,
		})

		if err := p.separator(lexer.RBRACKET, "]"); err != nil {
			return nil, err
		}
	}

	if _, err := p.expect(lexer.RBRACKET); err != nil {
		return nil, err
	}

	directive := &ast.LayersDirective{
		Base:   ast.Base{Line: start.Line, Column: start.Column},
		Layers: layers,
	}

	// Optional blend mode: `blend: <mode>` for every name, or a per-function
	// map `blend: {fetch: fallback, total: chain, _: collect}` where `_` is
	// the default for names not listed. Without the colon, `blend` is a name
	// of the main expression.
	if p.isWord("blend") && p.peek(1).Type == lexer.COLON {
		p.advance() // consume "blend"
		if _, err := p.expect(lexer.COLON); err != nil {
			return nil, err
		}
		if p.match(lexer.LBRACE) {
			if err := p.parseBlendMap(directive); err != nil {
				return nil, err
			}
		} else {
			mode, err := p.parseBlendMode()
			if err != nil {
				return nil, err
			}
			directive.BlendMode = mode
		}
	}

	return directive, nil
}

var validBlendModes = map[string]bool{"override": true, "chain": true, "collect": true, "fallback": true}

// parseBlendMode consumes one blend mode name and validates it.
func (p *Parser) parseBlendMode() (string, error) {
	if !p.match(lexer.IDENTIFIER) {
		return "", p.error(fmt.Sprintf("expected a blend mode (override, chain, collect, or fallback), got %s", p.current().Type))
	}
	mode := p.current().Value.(string)
	if !validBlendModes[mode] {
		return "", p.error(fmt.Sprintf("unknown blend mode '%s': must be override, chain, collect, or fallback", mode))
	}
	p.advance()
	return mode, nil
}

// parseBlendMap parses `{name: mode, ...}` into the directive.
func (p *Parser) parseBlendMap(directive *ast.LayersDirective) error {
	p.advance() // {
	seen := make(map[string]bool)
	for !p.match(lexer.RBRACE) {
		nameToken, err := p.expect(lexer.IDENTIFIER)
		if err != nil {
			return err
		}
		name := nameToken.Value.(string)
		if seen[name] {
			return fmt.Errorf("parser error at %d:%d: blend mode for '%s' is given twice", nameToken.Line, nameToken.Column, name)
		}
		seen[name] = true
		if _, err := p.expect(lexer.COLON); err != nil {
			return err
		}
		mode, err := p.parseBlendMode()
		if err != nil {
			return err
		}
		if name == "_" {
			directive.BlendMode = mode
		} else {
			directive.BlendEntries = append(directive.BlendEntries, ast.BlendEntry{
				Name: name, Mode: mode, Line: nameToken.Line, Column: nameToken.Column,
			})
		}
		if p.match(lexer.COMMA) {
			p.advance()
		} else if !p.match(lexer.RBRACE) {
			return p.error(fmt.Sprintf("expected ',' or '}' in blend map, got %s", p.current().Type))
		}
	}
	p.advance() // }
	return nil
}

// parseLayerDeclaration parses @layer core { ... } declaration
func (p *Parser) parseLayerDeclaration() (*ast.LayerDeclaration, error) {
	start, err := p.expect(lexer.AT)
	if err != nil {
		return nil, err
	}

	if _, err := p.expect(lexer.LAYER); err != nil {
		return nil, err
	}

	// Optional purity annotation: @layer<pure|impure|data|debug> name
	var purity string
	if p.match(lexer.LT) {
		p.advance() // consume <
		purityToken, err := p.expect(lexer.IDENTIFIER)
		if err != nil {
			return nil, err
		}
		purity = purityToken.Value.(string)
		validPurity := map[string]bool{"pure": true, "impure": true, "data": true, "debug": true}
		if purity == "ui" {
			return nil, p.error("@layer<ui> was removed: a page is only a value, so the ui layer is pure — write @layer ui")
		}
		if !validPurity[purity] {
			return nil, p.error(fmt.Sprintf("unknown purity annotation '%s': must be pure, impure, data, or debug", purity))
		}
		if _, err := p.expect(lexer.GT); err != nil {
			return nil, err
		}
	}

	nameToken, err := p.expect(lexer.IDENTIFIER)
	if err != nil {
		return nil, err
	}

	if _, err := p.expect(lexer.LBRACE); err != nil {
		return nil, err
	}

	var definitions []ast.Node
	for !p.match(lexer.RBRACE) {
		def, err := p.parseDefinition()
		if err != nil {
			return nil, err
		}
		definitions = append(definitions, def)
	}

	if _, err := p.expect(lexer.RBRACE); err != nil {
		return nil, err
	}

	return &ast.LayerDeclaration{
		Base:        ast.Base{Line: start.Line, Column: start.Column},
		LayerName:   nameToken.Value.(string),
		Definitions: definitions,
		Purity:      purity,
	}, nil
}

// parseDefinition parses a definition inside an @layer block. Only `fn`
// definitions are allowed: a stray expression is almost always the tail of
// the previous function written as if it were a statement, e.g.
//
//	fn f(x) =
//	  let r = g(x) in
//	  log(r)
//	  r          ← parsed as a separate "definition"
func (p *Parser) parseDefinition() (ast.Node, error) {
	if p.match(lexer.FN) {
		return p.parseFunctionDef()
	}
	return nil, p.error(fmt.Sprintf(
		"expected 'fn' in @layer block, got %s — a function body is a single expression; to sequence steps use `let _ = step in next`",
		p.current().Type))
}

// parseFunctionDef parses function definition: fn name(params) = body
func (p *Parser) parseFunctionDef() (*ast.FunctionDef, error) {
	start, err := p.expect(lexer.FN)
	if err != nil {
		return nil, err
	}

	nameToken, err := p.expect(lexer.IDENTIFIER)
	if err != nil {
		return nil, err
	}

	params, err := p.parseParameters()
	if err != nil {
		return nil, err
	}

	if _, err := p.expect(lexer.ASSIGN); err != nil {
		return nil, err
	}

	// Parse body
	body, err := p.parseExpression()
	if err != nil {
		return nil, err
	}

	return &ast.FunctionDef{
		Base:   ast.Base{Line: start.Line, Column: start.Column},
		Name:   nameToken.Value.(string),
		Params: params,
		Body:   body,
	}, nil
}

// parseParameters parses the parameters of a function, with the parentheses:
// (x, y). A name is given once, since the last value would hide the others;
// `_` can be repeated.
func (p *Parser) parseParameters() ([]string, error) {
	if _, err := p.expect(lexer.LPAREN); err != nil {
		return nil, err
	}

	var params []string
	for !p.match(lexer.RPAREN) {
		param, err := p.expect(lexer.IDENTIFIER)
		if err != nil {
			return nil, err
		}
		name := param.Value.(string)
		if name != "_" && slices.Contains(params, name) {
			return nil, fmt.Errorf("parser error at %d:%d: the parameter '%s' is given twice", param.Line, param.Column, name)
		}
		params = append(params, name)

		if err := p.separator(lexer.RPAREN, ")"); err != nil {
			return nil, err
		}
	}

	if _, err := p.expect(lexer.RPAREN); err != nil {
		return nil, err
	}
	return params, nil
}

// parseExpression parses an expression
func (p *Parser) parseExpression() (ast.Node, error) {
	// Let binding
	if p.match(lexer.LET) {
		return p.parseLetBinding()
	}

	// Match expression
	if p.match(lexer.MATCH) {
		return p.parseMatch()
	}

	// Lambda
	if p.match(lexer.LAMBDA) {
		return p.parseLambda()
	}

	// Conditional: if cond then a else b
	if p.isWord("if") {
		return p.parseIf()
	}

	// Binary operations and other expressions
	return p.parseBinaryOp(0)
}

// isWord reports whether the current token is the identifier word. Soft
// keywords (if/then/else, when, blend) are lexed as identifiers and only
// mean something in specific positions.
func (p *Parser) isWord(word string) bool {
	t := p.current()
	if t.Type != lexer.IDENTIFIER {
		return false
	}
	s, _ := t.Value.(string)
	return s == word
}

// expectWord consumes the identifier word or reports an error.
func (p *Parser) expectWord(word string) error {
	if !p.isWord(word) {
		return p.error(fmt.Sprintf("expected '%s', got %s", word, p.current().Type))
	}
	p.advance()
	return nil
}

// parseIf parses: if <cond> then <expr> else <expr>
func (p *Parser) parseIf() (*ast.IfExpr, error) {
	start := p.advance() // "if"

	cond, err := p.parseExpression()
	if err != nil {
		return nil, err
	}
	if err := p.expectWord("then"); err != nil {
		return nil, err
	}
	thenBranch, err := p.parseExpression()
	if err != nil {
		return nil, err
	}
	if err := p.expectWord("else"); err != nil {
		return nil, err
	}
	elseBranch, err := p.parseExpression()
	if err != nil {
		return nil, err
	}

	return &ast.IfExpr{
		Base: ast.Base{Line: start.Line, Column: start.Column},
		Cond: cond,
		Then: thenBranch,
		Else: elseBranch,
	}, nil
}

// parseTemplate turns a TEMPLATE token into an InterpolatedString by
// parsing each {expr} segment with a sub-parser. Token positions are
// shifted so errors point at the real location inside the string.
func (p *Parser) parseTemplate() (*ast.InterpolatedString, error) {
	tok := p.advance()
	parts, _ := tok.Value.([]lexer.StringPart)

	node := &ast.InterpolatedString{Base: ast.Base{Line: tok.Line, Column: tok.Column}}
	for _, part := range parts {
		if !part.IsExpr {
			node.Parts = append(node.Parts, &ast.StringLiteral{
				Base:  ast.Base{Line: tok.Line, Column: tok.Column},
				Value: part.Text,
			})
			continue
		}

		tokens, err := lexer.Tokenize(part.Expr)
		if err != nil {
			return nil, fmt.Errorf("lexer error at %d:%d: in interpolation: %v", part.Line, part.Column, err)
		}
		for i := range tokens {
			if tokens[i].Line == 1 {
				tokens[i].Column += part.Column - 1
			}
			tokens[i].Line += part.Line - 1
		}

		sub := NewParser(tokens)
		sub.gensym = p.gensym
		expr, err := sub.parseExpression()
		if err != nil {
			return nil, err
		}
		if !sub.match(lexer.EOF) {
			return nil, sub.error(fmt.Sprintf("unexpected %s in interpolation", sub.current().Type))
		}
		p.gensym = sub.gensym
		node.Parts = append(node.Parts, expr)
	}
	return node, nil
}

// parseLetBinding parses let binding: let x = value in body
func (p *Parser) parseLetBinding() (*ast.LetBinding, error) {
	start, err := p.expect(lexer.LET)
	if err != nil {
		return nil, err
	}

	nameToken, err := p.expect(lexer.IDENTIFIER)
	if err != nil {
		return nil, err
	}

	if _, err := p.expect(lexer.ASSIGN); err != nil {
		return nil, err
	}

	value, err := p.parseExpression()
	if err != nil {
		return nil, err
	}

	if _, err := p.expect(lexer.IN); err != nil {
		return nil, err
	}

	body, err := p.parseExpression()
	if err != nil {
		return nil, err
	}

	return &ast.LetBinding{
		Base:  ast.Base{Line: start.Line, Column: start.Column},
		Name:  nameToken.Value.(string),
		Value: value,
		Body:  body,
	}, nil
}

// parseMatch parses match expression
func (p *Parser) parseMatch() (*ast.Match, error) {
	start, err := p.expect(lexer.MATCH)
	if err != nil {
		return nil, err
	}

	value, err := p.parseExpression()
	if err != nil {
		return nil, err
	}

	if _, err := p.expect(lexer.WITH); err != nil {
		return nil, err
	}

	if !p.match(lexer.PIPE) {
		return nil, p.error(fmt.Sprintf("expected '|' and a first case after 'with', got %s", p.current().Type))
	}
	var cases []*ast.MatchCase
	for p.match(lexer.PIPE) {
		p.advance() // consume |

		pattern, err := p.parsePattern()
		if err != nil {
			return nil, err
		}
		if err := checkPatternNames(pattern, make(map[string]bool)); err != nil {
			return nil, err
		}

		// Optional guard: when <expr>
		var guard ast.Node
		if p.current().Type == lexer.IDENTIFIER && p.current().Value != nil && p.current().Value.(string) == "when" {
			p.advance() // consume "when"
			guard, err = p.parseExpression()
			if err != nil {
				return nil, err
			}
		}

		if _, err := p.expect(lexer.ARROW); err != nil {
			return nil, err
		}

		body, err := p.parseExpression()
		if err != nil {
			return nil, err
		}

		cases = append(cases, &ast.MatchCase{
			Base:    ast.Base{Line: pattern.Pos().Line, Column: pattern.Pos().Column},
			Pattern: pattern,
			Guard:   guard,
			Body:    body,
		})
	}

	return &ast.Match{
		Base:  ast.Base{Line: start.Line, Column: start.Column},
		Value: value,
		Cases: cases,
	}, nil
}

// parsePattern parses a pattern in a match expression
func (p *Parser) parsePattern() (ast.Node, error) {
	token := p.current()

	// Number pattern
	if p.match(lexer.NUMBER) {
		numToken := p.advance()
		return &ast.NumberPattern{
			Base:  ast.Base{Line: numToken.Line, Column: numToken.Column},
			Value: numToken.Value,
		}, nil
	}

	// String pattern
	if p.match(lexer.STRING) {
		strToken := p.advance()
		return &ast.StringPattern{
			Base:  ast.Base{Line: strToken.Line, Column: strToken.Column},
			Value: strToken.Value.(string),
		}, nil
	}

	if p.match(lexer.TEMPLATE) {
		return nil, p.error("string patterns cannot contain {…} interpolation (use a single-quoted string or escape the brace as \\{)")
	}

	// Boolean pattern
	if p.match(lexer.BOOLEAN) {
		boolToken := p.advance()
		return &ast.BooleanPattern{
			Base:  ast.Base{Line: boolToken.Line, Column: boolToken.Column},
			Value: boolToken.Value.(bool),
		}, nil
	}

	// List pattern
	if p.match(lexer.LBRACKET) {
		return p.parseListPattern()
	}

	// Record pattern
	if p.match(lexer.LBRACE) {
		return p.parseRecordPattern()
	}

	// Identifier pattern (variable binding or wildcard)
	if p.match(lexer.IDENTIFIER) {
		idToken := p.advance()
		return &ast.IdentifierPattern{
			Base: ast.Base{Line: idToken.Line, Column: idToken.Column},
			Name: idToken.Value.(string),
		}, nil
	}

	return nil, p.error(fmt.Sprintf("expected pattern, got %s", token.Type))
}

// parseListPattern parses list pattern: [a, b, ...rest]
func (p *Parser) parseListPattern() (*ast.ListPattern, error) {
	start, err := p.expect(lexer.LBRACKET)
	if err != nil {
		return nil, err
	}

	var elements []ast.Node
	var rest string
	var restPos ast.Position

	for !p.match(lexer.RBRACKET) {
		if p.match(lexer.ELLIPSIS) {
			p.advance()
			restToken, err := p.expect(lexer.IDENTIFIER)
			if err != nil {
				return nil, err
			}
			rest = restToken.Value.(string)
			restPos = ast.Position{Line: restToken.Line, Column: restToken.Column}
			break
		} else {
			pattern, err := p.parsePattern()
			if err != nil {
				return nil, err
			}
			elements = append(elements, pattern)
		}

		if err := p.separator(lexer.RBRACKET, "]"); err != nil {
			return nil, err
		}
	}

	if _, err := p.expect(lexer.RBRACKET); err != nil {
		return nil, err
	}

	return &ast.ListPattern{
		Base:     ast.Base{Line: start.Line, Column: start.Column},
		Elements: elements,
		Rest:     rest,
		RestPos:  restPos,
	}, nil
}

// parseRecordPattern parses record pattern: {name: n, age: a}
// Fields are partial — extra fields in the value are ignored.
// Each field value is a sub-pattern.
func (p *Parser) parseRecordPattern() (*ast.RecordPattern, error) {
	start, err := p.expect(lexer.LBRACE)
	if err != nil {
		return nil, err
	}

	fields, err := p.parseRecordFields(p.parsePattern)
	if err != nil {
		return nil, err
	}

	return &ast.RecordPattern{
		Base:   ast.Base{Line: start.Line, Column: start.Column},
		Fields: fields,
	}, nil
}

// parseLambda parses lambda: λ(x, y) -> body
func (p *Parser) parseLambda() (*ast.Lambda, error) {
	start, err := p.expect(lexer.LAMBDA)
	if err != nil {
		return nil, err
	}

	params, err := p.parseParameters()
	if err != nil {
		return nil, err
	}

	if _, err := p.expect(lexer.ARROW); err != nil {
		return nil, err
	}

	body, err := p.parseExpression()
	if err != nil {
		return nil, err
	}

	return &ast.Lambda{
		Base:   ast.Base{Line: start.Line, Column: start.Column},
		Params: params,
		Body:   body,
	}, nil
}

// parseBinaryOp parses binary operations with precedence climbing
func (p *Parser) parseBinaryOp(precedence int) (ast.Node, error) {
	left, err := p.parseUnaryOp()
	if err != nil {
		return nil, err
	}

	for {
		opToken := p.current()
		opPrecedence := p.getPrecedence(opToken.Type)

		// Stop if not a binary operator (precedence 0) or precedence too low
		if opPrecedence == 0 || opPrecedence < precedence {
			break
		}

		operator := p.advance()
		// The right side only takes stronger operators, so a - b - c is
		// (a - b) - c. Powers go the other way: a ^ b ^ c is a ^ (b ^ c).
		rightPrecedence := opPrecedence + 1
		if operator.Type == lexer.CARET {
			rightPrecedence = opPrecedence
		}
		right, err := p.parseBinaryOp(rightPrecedence)
		if err != nil {
			return nil, err
		}

		left = &ast.BinaryOp{
			Base:     ast.Base{Line: operator.Line, Column: operator.Column},
			Operator: operator.Value.(string),
			Left:     left,
			Right:    right,
		}
	}

	return left, nil
}

// parseUnaryOp parses unary operations. A minus is weaker than a power and
// stronger than the other operators: -a ^ b is -(a ^ b). `not` applies to a whole comparison: not a == b is not (a == b),
// and not a and b is (not a) and b.
func (p *Parser) parseUnaryOp() (ast.Node, error) {
	if p.match(lexer.MINUS, lexer.NOT) {
		opToken := p.advance()
		weakest := lexer.CARET // the weakest operator that the operand can have
		if opToken.Type == lexer.NOT {
			weakest = lexer.EQ
		}
		operand, err := p.parseBinaryOp(p.getPrecedence(weakest))
		if err != nil {
			return nil, err
		}

		return &ast.UnaryOp{
			Base:     ast.Base{Line: opToken.Line, Column: opToken.Column},
			Operator: opToken.Value.(string),
			Operand:  operand,
		}, nil
	}

	return p.parsePostfix()
}

// parsePostfix parses postfix operations (function calls, member access)
func (p *Parser) parsePostfix() (ast.Node, error) {
	expr, err := p.parsePrimary()
	if err != nil {
		return nil, err
	}

	for {
		// Function call
		if p.match(lexer.LPAREN) {
			callLine, callCol := expr.Pos().Line, expr.Pos().Column
			p.advance()
			var arguments []ast.Node
			var holeNames []string // gensym names assigned to holes in this call, in order

			for !p.match(lexer.RPAREN) {
				// Partial application hole: f(a, ?, b) → fn(<gensym>) = f(a, <gensym>, b)
				// Generated names start with \x00, which the lexer cannot produce from source,
				// so they are structurally guaranteed to never conflict with user identifiers.
				if p.match(lexer.QUESTION) {
					holeToken := p.advance()
					paramName := fmt.Sprintf("\x00h%d", p.gensym)
					p.gensym++
					holeNames = append(holeNames, paramName)
					arguments = append(arguments, &ast.Identifier{
						Base: ast.Base{Line: holeToken.Line, Column: holeToken.Column},
						Name: paramName,
					})
				} else {
					arg, err := p.parseExpression()
					if err != nil {
						return nil, err
					}
					arguments = append(arguments, arg)
				}

				if err := p.separator(lexer.RPAREN, ")"); err != nil {
					return nil, err
				}
			}

			if _, err := p.expect(lexer.RPAREN); err != nil {
				return nil, err
			}

			callNode := &ast.FunctionCall{
				Base:      ast.Base{Line: callLine, Column: callCol},
				Function:  expr,
				Arguments: arguments,
			}

			if len(holeNames) > 0 {
				// Desugar into a lambda: f(a, ?, b) → fn(\x00h42) = f(a, \x00h42, b)
				expr = &ast.Lambda{
					Base:   ast.Base{Line: callLine, Column: callCol},
					Params: holeNames,
					Body:   callNode,
				}
			} else {
				expr = callNode
			}

		} else if p.match(lexer.DOT) {
			// Member access
			p.advance()
			memberToken, err := p.expect(lexer.IDENTIFIER)
			if err != nil {
				return nil, err
			}

			expr = &ast.MemberAccess{
				Base:   ast.Base{Line: expr.Pos().Line, Column: expr.Pos().Column},
				Object: expr,
				Member: memberToken.Value.(string),
			}

		} else {
			break
		}
	}

	return expr, nil
}

// parsePrimary parses primary expressions (literals, identifiers, parenthesized)
func (p *Parser) parsePrimary() (ast.Node, error) {
	token := p.current()

	// Number literal
	if p.match(lexer.NUMBER) {
		numToken := p.advance()
		return &ast.NumberLiteral{
			Base:  ast.Base{Line: numToken.Line, Column: numToken.Column},
			Value: numToken.Value,
		}, nil
	}

	// String literal
	if p.match(lexer.STRING) {
		strToken := p.advance()
		return &ast.StringLiteral{
			Base:  ast.Base{Line: strToken.Line, Column: strToken.Column},
			Value: strToken.Value.(string),
		}, nil
	}

	// Interpolated string literal
	if p.match(lexer.TEMPLATE) {
		return p.parseTemplate()
	}

	// Boolean literal
	if p.match(lexer.BOOLEAN) {
		boolToken := p.advance()
		return &ast.BooleanLiteral{
			Base:  ast.Base{Line: boolToken.Line, Column: boolToken.Column},
			Value: boolToken.Value.(bool),
		}, nil
	}

	// List literal
	if p.match(lexer.LBRACKET) {
		return p.parseListLiteral()
	}

	// Record literal
	if p.match(lexer.LBRACE) {
		return p.parseRecordLiteral()
	}

	// Identifier
	if p.match(lexer.IDENTIFIER) {
		idToken := p.advance()
		return &ast.Identifier{
			Base: ast.Base{Line: idToken.Line, Column: idToken.Column},
			Name: idToken.Value.(string),
		}, nil
	}

	// Parenthesized expression or tuple
	if p.match(lexer.LPAREN) {
		p.advance()

		// Empty tuple
		if p.match(lexer.RPAREN) {
			p.advance()
			return &ast.TupleLiteral{
				Base:     ast.Base{Line: token.Line, Column: token.Column},
				Elements: []ast.Node{},
			}, nil
		}

		first, err := p.parseExpression()
		if err != nil {
			return nil, err
		}

		// Tuple
		if p.match(lexer.COMMA) {
			elements := []ast.Node{first}
			for p.match(lexer.COMMA) {
				p.advance()
				if !p.match(lexer.RPAREN) {
					elem, err := p.parseExpression()
					if err != nil {
						return nil, err
					}
					elements = append(elements, elem)
				}
			}

			if _, err := p.expect(lexer.RPAREN); err != nil {
				return nil, err
			}

			return &ast.TupleLiteral{
				Base:     ast.Base{Line: token.Line, Column: token.Column},
				Elements: elements,
			}, nil
		}

		// Parenthesized expression
		if _, err := p.expect(lexer.RPAREN); err != nil {
			return nil, err
		}
		return first, nil
	}

	// Introspection expressions: @which name | @inspect layer | @diff layerA layerB
	if p.match(lexer.AT) {
		if p.peek(1).Type == lexer.IDENTIFIER {
			return p.parseIntrospectionExpr()
		}
	}

	return nil, p.error(fmt.Sprintf("unexpected token: %s", token.Type))
}

// parseIntrospectionExpr parses @which name | @inspect layer | @diff a b
func (p *Parser) parseIntrospectionExpr() (*ast.IntrospectionExpr, error) {
	atToken, err := p.expect(lexer.AT)
	if err != nil {
		return nil, err
	}

	opToken, err := p.expect(lexer.IDENTIFIER)
	if err != nil {
		return nil, err
	}
	op := opToken.Value.(string)

	var args []string
	switch op {
	case "which", "inspect":
		// single identifier argument
		argToken, err := p.expect(lexer.IDENTIFIER)
		if err != nil {
			return nil, err
		}
		args = []string{argToken.Value.(string)}
	case "diff":
		// two identifier arguments
		aToken, err := p.expect(lexer.IDENTIFIER)
		if err != nil {
			return nil, err
		}
		bToken, err := p.expect(lexer.IDENTIFIER)
		if err != nil {
			return nil, err
		}
		args = []string{aToken.Value.(string), bToken.Value.(string)}
	default:
		return nil, fmt.Errorf("parser error at %d:%d: unknown introspection op '@%s': expected @which, @inspect, or @diff", atToken.Line, atToken.Column, op)
	}

	return &ast.IntrospectionExpr{
		Base: ast.Base{Line: atToken.Line, Column: atToken.Column},
		Op:   op,
		Args: args,
	}, nil
}

// parseListLiteral parses list literal: [1, 2, 3]
func (p *Parser) parseListLiteral() (*ast.ListLiteral, error) {
	start, err := p.expect(lexer.LBRACKET)
	if err != nil {
		return nil, err
	}

	var elements []ast.Node
	for !p.match(lexer.RBRACKET) {
		elem, err := p.parseExpression()
		if err != nil {
			return nil, err
		}
		elements = append(elements, elem)

		if err := p.separator(lexer.RBRACKET, "]"); err != nil {
			return nil, err
		}
	}

	if _, err := p.expect(lexer.RBRACKET); err != nil {
		return nil, err
	}

	return &ast.ListLiteral{
		Base:     ast.Base{Line: start.Line, Column: start.Column},
		Elements: elements,
	}, nil
}

// parseRecordLiteral parses a record literal `{name: "Layer", version: 1}`
// or a record update `{model | count: model.count + 1}` (Elm syntax).
func (p *Parser) parseRecordLiteral() (ast.Node, error) {
	start, err := p.expect(lexer.LBRACE)
	if err != nil {
		return nil, err
	}

	// `{ident:` or `{}` is a literal; anything else is `{expr | ...}`.
	isLiteral := p.match(lexer.RBRACE) || (p.match(lexer.IDENTIFIER) && p.peek(1).Type == lexer.COLON)
	var base ast.Node
	if !isLiteral {
		base, err = p.parseExpression()
		if err != nil {
			return nil, err
		}
		if !p.match(lexer.PIPE) {
			return nil, p.error(fmt.Sprintf("expected '|' in record update {record | field: value}, got %s", p.current().Type))
		}
		p.advance() // |
	}

	fields, err := p.parseRecordFields(p.parseExpression)
	if err != nil {
		return nil, err
	}

	if base != nil {
		if len(fields) == 0 {
			return nil, p.error("a record update needs at least one field: {record | field: value}")
		}
		return &ast.RecordUpdate{
			Base:   ast.Base{Line: start.Line, Column: start.Column},
			Record: base,
			Fields: fields,
		}, nil
	}
	return &ast.RecordLiteral{
		Base:   ast.Base{Line: start.Line, Column: start.Column},
		Fields: fields,
	}, nil
}

// parseRecordFields parses `name: value, ...` up to and including the
// closing brace. parseValue reads a value: an expression, or a pattern.
func (p *Parser) parseRecordFields(parseValue func() (ast.Node, error)) ([]ast.Field, error) {
	var fields []ast.Field
	for !p.match(lexer.RBRACE) {
		keyToken, err := p.expect(lexer.IDENTIFIER)
		if err != nil {
			return nil, err
		}
		key := keyToken.Value.(string)
		if slices.ContainsFunc(fields, func(f ast.Field) bool { return f.Name == key }) {
			return nil, fmt.Errorf("parser error at %d:%d: field '%s' is given twice", keyToken.Line, keyToken.Column, key)
		}

		if _, err := p.expect(lexer.COLON); err != nil {
			return nil, err
		}

		value, err := parseValue()
		if err != nil {
			return nil, err
		}
		fields = append(fields, ast.Field{Name: key, Value: value})

		if err := p.separator(lexer.RBRACE, "}"); err != nil {
			return nil, err
		}
	}
	if _, err := p.expect(lexer.RBRACE); err != nil {
		return nil, err
	}
	return fields, nil
}

// checkPatternNames refuses a pattern that gives the same name to two parts
// of the value: only one of them could have it. seen has the names so far.
func checkPatternNames(pattern ast.Node, seen map[string]bool) error {
	bind := func(name string, at ast.Position) error {
		if name != "_" && seen[name] {
			return fmt.Errorf("parser error at %d:%d: the name '%s' is used twice in the pattern", at.Line, at.Column, name)
		}
		seen[name] = true
		return nil
	}
	switch pat := pattern.(type) {
	case *ast.IdentifierPattern:
		return bind(pat.Name, pat.Pos())
	case *ast.ListPattern:
		for _, element := range pat.Elements {
			if err := checkPatternNames(element, seen); err != nil {
				return err
			}
		}
		if pat.Rest != "" {
			return bind(pat.Rest, pat.RestPos)
		}
	case *ast.RecordPattern:
		for _, field := range pat.Fields {
			if err := checkPatternNames(field.Value, seen); err != nil {
				return err
			}
		}
	}
	return nil
}

// getPrecedence returns operator precedence
func (p *Parser) getPrecedence(tokenType lexer.TokenType) int {
	precedenceTable := map[lexer.TokenType]int{
		lexer.OR:      1,
		lexer.AND:     2,
		lexer.EQ:      3,
		lexer.NEQ:     3,
		lexer.LT:      4,
		lexer.GT:      4,
		lexer.LTE:     4,
		lexer.GTE:     4,
		lexer.PLUS:    5,
		lexer.MINUS:   5,
		lexer.STAR:    6,
		lexer.SLASH:   6,
		lexer.PERCENT: 6,
		lexer.CARET:   7,
	}

	if prec, ok := precedenceTable[tokenType]; ok {
		return prec
	}
	return 0
}

// Parse is a convenience function to parse tokens
func Parse(tokens []lexer.Token) (*ast.Program, error) {
	parser := NewParser(tokens)
	return parser.Parse()
}
