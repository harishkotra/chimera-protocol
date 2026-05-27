package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

type chaosEvent struct {
	Time         string `json:"time"`
	Type         string `json:"type"`
	Block        uint64 `json:"block,omitempty"`
	Target       string `json:"target,omitempty"`
	Message      string `json:"message"`
	RawInput     any    `json:"rawInput,omitempty"`
	Inference    any    `json:"inference,omitempty"`
	TxHash       string `json:"txHash,omitempty"`
	LatencyMs    *int64 `json:"latencyMs,omitempty"`
	VaultBalance string `json:"vaultBalance,omitempty"`
	Health       string `json:"health,omitempty"`
}

type logMsg struct {
	Event chaosEvent
}

type sourceClosedMsg struct{}

type tickMsg time.Time

type model struct {
	events       <-chan chaosEvent
	width        int
	height       int
	block        uint64
	health       string
	latency      string
	vaultBalance string
	targets      []string
	stream       []string
	source       string
	lastUpdated  time.Time
}

var (
	panelStyle = lipgloss.NewStyle().
			Border(lipgloss.RoundedBorder()).
			BorderForeground(lipgloss.Color("63")).
			Padding(0, 1)

	titleStyle = lipgloss.NewStyle().
			Bold(true).
			Foreground(lipgloss.Color("86"))

	labelStyle = lipgloss.NewStyle().
			Foreground(lipgloss.Color("245"))

	valueStyle = lipgloss.NewStyle().
			Foreground(lipgloss.Color("231"))

	warnStyle = lipgloss.NewStyle().
			Foreground(lipgloss.Color("214"))

	errorStyle = lipgloss.NewStyle().
			Foreground(lipgloss.Color("203"))

	okStyle = lipgloss.NewStyle().
		Foreground(lipgloss.Color("82"))
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	events := make(chan chaosEvent, 256)
	go startInputPump(ctx, events)

	program := tea.NewProgram(newModel(events), tea.WithAltScreen())
	if _, err := program.Run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func newModel(events <-chan chaosEvent) model {
	return model{
		events:       events,
		health:       "starting",
		latency:      "n/a",
		vaultBalance: "n/a",
		source:       sourceDescription(),
		lastUpdated:  time.Now(),
		stream: []string{
			"waiting for Chimera agent telemetry...",
		},
	}
}

func (m model) Init() tea.Cmd {
	return tea.Batch(waitForLog(m.events), tick())
}

func (m model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch typed := msg.(type) {
	case tea.WindowSizeMsg:
		m.width = typed.Width
		m.height = typed.Height
		return m, nil
	case logMsg:
		m.applyEvent(typed.Event)
		return m, waitForLog(m.events)
	case sourceClosedMsg:
		m.health = "source closed"
		m.appendStream(warnStyle.Render("input source closed"))
		return m, nil
	case tickMsg:
		m.lastUpdated = time.Time(typed)
		return m, tick()
	case tea.KeyMsg:
		switch typed.String() {
		case "ctrl+c", "q":
			return m, tea.Quit
		}
	}

	return m, nil
}

func (m model) View() string {
	width := m.width
	height := m.height
	if width == 0 {
		width = 110
	}
	if height == 0 {
		height = 32
	}

	topHeight := 7
	bodyHeight := max(10, height-topHeight-1)
	leftWidth := max(34, width*36/100)
	rightWidth := max(40, width-leftWidth-1)

	top := panelStyle.Width(width - 2).Height(topHeight - 2).Render(m.renderTop())
	left := panelStyle.Width(leftWidth - 2).Height(bodyHeight - 2).Render(m.renderLeft(bodyHeight - 2))
	right := panelStyle.Width(rightWidth - 2).Height(bodyHeight - 2).Render(m.renderRight(bodyHeight-2, rightWidth-4))

	return top + "\n" + lipgloss.JoinHorizontal(lipgloss.Top, left, right)
}

func (m *model) applyEvent(event chaosEvent) {
	if event.Block != 0 {
		m.block = event.Block
	}
	if event.Health != "" {
		m.health = event.Health
	}
	if event.LatencyMs != nil {
		m.latency = fmt.Sprintf("%d ms", *event.LatencyMs)
	}
	if event.VaultBalance != "" {
		m.vaultBalance = event.VaultBalance
	}
	if event.Target != "" {
		m.addTarget(event.Target)
	}

	m.appendStream(formatEvent(event))
}

func (m *model) addTarget(target string) {
	for _, existing := range m.targets {
		if strings.EqualFold(existing, target) {
			return
		}
	}
	m.targets = append(m.targets, target)
}

func (m *model) appendStream(line string) {
	m.stream = append(m.stream, line)
	if len(m.stream) > 500 {
		m.stream = m.stream[len(m.stream)-500:]
	}
}

func (m model) renderTop() string {
	updated := m.lastUpdated.Format("15:04:05")
	lines := []string{
		titleStyle.Render("CHIMERA PROTOCOL") + valueStyle.Render(" | Somnia Agentic L1 Control Room"),
		fmt.Sprintf("%s %d    %s %s    %s %s", labelStyle.Render("Block:"), m.block, labelStyle.Render("Health:"), healthView(m.health), labelStyle.Render("Latency:"), valueStyle.Render(m.latency)),
		fmt.Sprintf("%s %s    %s %s", labelStyle.Render("Source:"), valueStyle.Render(m.source), labelStyle.Render("Updated:"), valueStyle.Render(updated)),
	}
	return strings.Join(lines, "\n")
}

func (m model) renderLeft(height int) string {
	targetLines := []string{}
	if len(m.targets) == 0 {
		targetLines = append(targetLines, labelStyle.Render("no active target observed"))
	} else {
		for _, target := range m.targets {
			targetLines = append(targetLines, valueStyle.Render(truncateMiddle(target, 30)))
		}
	}

	lines := []string{
		titleStyle.Render("Active Chimera Agents"),
		"",
		labelStyle.Render("Agent"),
		valueStyle.Render("chimera-adversary-0"),
		"",
		labelStyle.Render("Vault Balance"),
		valueStyle.Render(m.vaultBalance),
		"",
		labelStyle.Render("Targets"),
		strings.Join(targetLines, "\n"),
		"",
		labelStyle.Render("Controls"),
		valueStyle.Render("q / ctrl+c to quit"),
	}

	return fitLines(lines, height)
}

func (m model) renderRight(height int, width int) string {
	lines := []string{titleStyle.Render("Live Chaos Stream"), ""}
	available := max(1, height-len(lines))
	start := max(0, len(m.stream)-available)
	for _, line := range m.stream[start:] {
		lines = append(lines, hardWrap(line, width)...)
	}
	return fitLines(lines, height)
}

func waitForLog(events <-chan chaosEvent) tea.Cmd {
	return func() tea.Msg {
		event, ok := <-events
		if !ok {
			return sourceClosedMsg{}
		}
		return logMsg{Event: event}
	}
}

func tick() tea.Cmd {
	return tea.Tick(time.Second, func(t time.Time) tea.Msg {
		return tickMsg(t)
	})
}

func startInputPump(ctx context.Context, out chan<- chaosEvent) {
	if os.Getenv("CHIMERA_TUI_INPUT") == "stdin" {
		scanReader(ctx, "stdin", os.Stdin, out)
		close(out)
		return
	}

	if cmdLine := os.Getenv("CHIMERA_AGENT_CMD"); cmdLine != "" {
		runAgentProcess(ctx, cmdLine, out)
		close(out)
		return
	}

	runDemoFeed(ctx, out)
	close(out)
}

func runAgentProcess(ctx context.Context, cmdLine string, out chan<- chaosEvent) {
	cmd := exec.CommandContext(ctx, "sh", "-c", cmdLine)

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		send(ctx, out, systemEvent("error", "failed to open agent stdout: "+err.Error()))
		return
	}

	stderr, err := cmd.StderrPipe()
	if err != nil {
		send(ctx, out, systemEvent("error", "failed to open agent stderr: "+err.Error()))
		return
	}

	if err := cmd.Start(); err != nil {
		send(ctx, out, systemEvent("error", "failed to start agent: "+err.Error()))
		return
	}

	done := make(chan struct{})
	go func() {
		scanReader(ctx, "agent", stdout, out)
		close(done)
	}()
	go scanPlainText(ctx, "agent-stderr", stderr, out)

	<-done
	if err := cmd.Wait(); err != nil && ctx.Err() == nil {
		send(ctx, out, systemEvent("error", "agent exited: "+err.Error()))
	}
}

func scanReader(ctx context.Context, source string, reader io.Reader, out chan<- chaosEvent) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 64*1024), 2*1024*1024)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}

		var event chaosEvent
		if err := json.Unmarshal([]byte(line), &event); err != nil {
			event = systemEvent("stream", source+": "+line)
		}
		normalizeEvent(&event)

		if !send(ctx, out, event) {
			return
		}
	}

	if err := scanner.Err(); err != nil && ctx.Err() == nil {
		send(ctx, out, systemEvent("error", source+" scanner error: "+err.Error()))
	}
}

func scanPlainText(ctx context.Context, source string, reader io.Reader, out chan<- chaosEvent) {
	scanner := bufio.NewScanner(reader)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line != "" && !send(ctx, out, systemEvent("error", source+": "+line)) {
			return
		}
	}
}

func runDemoFeed(ctx context.Context, out chan<- chaosEvent) {
	ticker := time.NewTicker(800 * time.Millisecond)
	defer ticker.Stop()

	block := uint64(1289000)
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			latency := int64(180 + block%70)
			event := chaosEvent{
				Time:         now.UTC().Format(time.RFC3339Nano),
				Type:         "telemetry",
				Block:        block,
				Target:       "0xMockDeFiPoolDemo",
				Message:      "demo telemetry: reserves A=500000e18 B=500000e18",
				LatencyMs:    &latency,
				VaultBalance: "10.0 STT",
				Health:       "sub-second",
			}
			if block%5 == 0 {
				event.Type = "inference_result"
				event.Message = "exploit candidate accepted"
				event.Inference = map[string]any{
					"parsed": map[string]any{
						"exploitFound": true,
						"amountIn":     "1000000000000000000",
						"minAmountOut": "495000000000000000000000",
					},
				}
			}
			if !send(ctx, out, event) {
				return
			}
			block++
		}
	}
}

func send(ctx context.Context, out chan<- chaosEvent, event chaosEvent) bool {
	select {
	case <-ctx.Done():
		return false
	case out <- event:
		return true
	}
}

func normalizeEvent(event *chaosEvent) {
	if event.Time == "" {
		event.Time = time.Now().UTC().Format(time.RFC3339Nano)
	}
	if event.Type == "" {
		event.Type = "stream"
	}
	if event.Message == "" {
		event.Message = "event received"
	}
}

func systemEvent(kind string, message string) chaosEvent {
	return chaosEvent{
		Time:    time.Now().UTC().Format(time.RFC3339Nano),
		Type:    kind,
		Message: message,
	}
}

func formatEvent(event chaosEvent) string {
	timestamp := event.Time
	if parsed, err := time.Parse(time.RFC3339Nano, event.Time); err == nil {
		timestamp = parsed.Local().Format("15:04:05.000")
	}

	prefix := fmt.Sprintf("[%s] %-16s", timestamp, strings.ToUpper(event.Type))
	if event.Block != 0 {
		prefix += fmt.Sprintf(" block=%d", event.Block)
	}
	if event.Target != "" {
		prefix += " target=" + truncateMiddle(event.Target, 18)
	}

	line := prefix + " | " + event.Message
	if event.TxHash != "" {
		line += " tx=" + truncateMiddle(event.TxHash, 24)
	}
	if event.RawInput != nil {
		line += " raw=" + compactJSON(event.RawInput, 900)
	}
	if event.Inference != nil {
		line += " llm=" + compactJSON(event.Inference, 900)
	}

	switch event.Type {
	case "error":
		return errorStyle.Render(line)
	case "execution":
		return okStyle.Render(line)
	case "skip":
		return warnStyle.Render(line)
	default:
		return valueStyle.Render(line)
	}
}

func compactJSON(value any, limit int) string {
	bytes, err := json.Marshal(value)
	if err != nil {
		return truncateMiddle(fmt.Sprint(value), limit)
	}
	return truncateMiddle(string(bytes), limit)
}

func healthView(health string) string {
	switch strings.ToLower(health) {
	case "online", "sub-second":
		return okStyle.Render(health)
	case "degraded", "source closed":
		return warnStyle.Render(health)
	case "error", "offline":
		return errorStyle.Render(health)
	default:
		return valueStyle.Render(health)
	}
}

func fitLines(lines []string, height int) string {
	if len(lines) > height {
		lines = lines[:height]
	}
	for len(lines) < height {
		lines = append(lines, "")
	}
	return strings.Join(lines, "\n")
}

func hardWrap(line string, width int) []string {
	if width <= 0 || lipgloss.Width(line) <= width {
		return []string{line}
	}

	plain := []rune(line)
	var wrapped []string
	for len(plain) > width {
		wrapped = append(wrapped, string(plain[:width]))
		plain = plain[width:]
	}
	if len(plain) > 0 {
		wrapped = append(wrapped, string(plain))
	}
	return wrapped
}

func truncateMiddle(value string, maxLen int) string {
	runes := []rune(value)
	if maxLen <= 0 || len(runes) <= maxLen {
		return value
	}
	if maxLen <= 3 {
		return string(runes[:maxLen])
	}

	left := (maxLen - 3) / 2
	right := maxLen - 3 - left
	return string(runes[:left]) + "..." + string(runes[len(runes)-right:])
}

func sourceDescription() string {
	if os.Getenv("CHIMERA_TUI_INPUT") == "stdin" {
		return "stdin"
	}
	if cmdLine := os.Getenv("CHIMERA_AGENT_CMD"); cmdLine != "" {
		return cmdLine
	}
	return "demo feed"
}
