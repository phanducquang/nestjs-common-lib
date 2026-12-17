package fixture;

import java.util.LinkedHashMap;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Configuration;

@Configuration
@EnableConfigurationProperties(BindingProperties.class)
@EnableAutoConfiguration(excludeName = "org.springframework.cloud.config.server.config.ConfigServerAutoConfiguration")
public class ConfigReader {
    public static void main(String[] args) throws Exception {
        var application = new SpringApplication(ConfigReader.class);
        application.setWebApplicationType(WebApplicationType.NONE);
        try (var context = application.run(args)) {
            var env = context.getEnvironment();
            var values = new LinkedHashMap<String, Object>();
            values.put("pool.size", env.getProperty("pool.size", Integer.class));
            values.put("feature.enabled", env.getProperty("feature.enabled", Boolean.class));
            values.put("pool.min", env.getProperty("pool.min", Integer.class));
            values.put("fixture.app-only", env.getProperty("fixture.app-only"));
            values.put("fixture.url", env.getProperty("fixture.url"));
            values.put("fixture.env-url", env.getProperty("fixture.env-url"));
            values.put("fixture.env-fallback", env.getProperty("fixture.env-fallback"));
            System.out.println("FIXTURE_VALUES=" + new ObjectMapper().writeValueAsString(values));
            System.out.println("FIXTURE_BINDING=" + new ObjectMapper().writeValueAsString(context.getBean(BindingProperties.class)));
        }
    }
}
