// Replace {{variables}} with real values (Plainwire does not resolve them into snippets, so secrets stay out).
package main

import (
	"fmt"
	"io"
	"net/http"
	"strings"
)

func main() {
	req, err := http.NewRequest("POST", "{{baseUrl}}/users?notify=true", strings.NewReader("{\n  \"name\": \"{{name}}\",\n  \"note\": \"quote \\\" and \\\\ and é and `tick`\"\n}"))
	if err != nil {
		panic(err)
	}
	req.Header.Set("X-Request-Id", "{{reqId}}")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer {{API_TOKEN}}")
	client := &http.Client{}
	res, err := client.Do(req)
	if err != nil {
		panic(err)
	}
	defer res.Body.Close()
	out, err := io.ReadAll(res.Body)
	if err != nil {
		panic(err)
	}
	fmt.Println(res.StatusCode, string(out))
}
