// Replace {{variables}} with real values (Plainwire does not resolve them into snippets, so secrets stay out).
package main

import (
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

func main() {
	form := url.Values{}
	form.Add("user", "ada")
	form.Add("pass", "{{PASSWORD}}")
	form.Add("q", "a b&c")
	req, err := http.NewRequest("POST", "http://localhost:8080/login", strings.NewReader(form.Encode()))
	if err != nil {
		panic(err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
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
